/**
 * Closing a browser, and cleaning up after it.
 *
 * A browser is not one process. It is a parent and a few dozen renderers, utility
 * processes and extensions, and killing only the parent leaves the rest running — which
 * is how a sign-in ends up leaving a whole browser behind, using hundreds of megabytes
 * for a window that was closed minutes ago.
 *
 * It also leaves its profile behind: a browser's user data directory is around eighty
 * megabytes, and on Windows a file that is still open cannot be deleted, so the removal
 * has to wait for the processes that are holding them.
 */

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { basename } from "node:path";

/** Whether a process is still running. */
function isAlive(pid) {
  try {
    // A signal of zero asks whether the process exists without touching it.
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * The server's own process and everything above it.
 *
 * The sweep below kills anything whose command line mentions the profile directory.
 * Nothing above the server is holding that directory open — but the shell that started
 * the server may well have the profile's name in its command line, because it was
 * copied there by whoever ran the command. Killing it would take the server down with
 * it, so the ancestors are spared.
 *
 * The chain is worked out once and kept: it does not change while the server runs.
 */
let ancestorPids = null;
function protectedPids() {
  if (ancestorPids) return ancestorPids;

  const pids = new Set([process.pid]);
  let pid = process.ppid;
  for (let depth = 0; depth < 8 && pid; depth += 1) {
    pids.add(pid);
    try {
      const output = execFileSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").ParentProcessId`,
        ],
        { encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "ignore"] },
      );
      pid = Number(output.trim()) || 0;
    } catch {
      break;
    }
  }

  ancestorPids = pids;
  return pids;
}

/**
 * Waits for a process to go away.
 *
 * The kill command returns when it has *asked* the tree to die, not when the last of it
 * has. The profile cannot be deleted until the last holder has let go of its files.
 */
export async function waitForExit(pid, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isAlive(pid)) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return !isAlive(pid);
}

/**
 * Kills a browser and everything it started.
 *
 * On Windows the process tree is killed with `taskkill`, which is the only thing that
 * reliably reaches the children. Elsewhere the process group is signalled, which is what
 * `detached: true` set up in the first place.
 *
 * The kill is repeated: Chrome starts a crash handler as it goes down, and a single pass
 * can miss one that was spawned a moment before the tree was taken apart.
 *
 * This waits for the kill to finish. The profile cannot be deleted while the browser is
 * still holding files in it, and the deletion is what happens next.
 */
export async function closeBrowserTree(pid, attempts = 3) {
  if (!pid) return;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (process.platform === "win32") {
      try {
        spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
      } catch {
        // Best effort.
      }
    } else {
      try {
        // The negative pid is the whole process group.
        process.kill(-pid, "SIGTERM");
      } catch {
        try {
          process.kill(pid, "SIGTERM");
        } catch {
          // Best effort.
        }
      }
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  // The parent may be gone while its children are not, so wait for it explicitly.
  await waitForExit(pid);
}

/**
 * Kills whatever is still holding a directory.
 *
 * `taskkill /T` walks the tree as it is at that moment, and a browser on its way out can
 * start a utility process after the walk has passed it — a GPU process after a crash,
 * most often, which lives in the profile directory and keeps a file open there. The
 * command line is the reliable way to find what is left, and the profile's own name is
 * on it.
 *
 * The name is matched rather than the path because Windows hands the same directory to
 * the browser under its short form, and the long path would not match.
 *
 * The name goes through the environment rather than the command line: PowerShell
 * concatenates a `-Command` string with the arguments after it, so a name passed that
 * way lands at the end of the script instead of in `$args`, and the script quietly does
 * nothing.
 *
 * The script is written for Windows PowerShell, which is what is on the machine: a pipe
 * at the *start* of a line is a PowerShell 7 thing, and Windows PowerShell reads it as
 * an empty pipe element and refuses the whole script. The pipe goes at the end of the
 * line instead.
 *
 * The processes are waited for. `Stop-Process` asks a process to go, and it goes a
 * moment later; deleting the profile in between fails for exactly the reason the
 * deletion was needed, and the retry has to happen all over again.
 */
async function killProcessesUsingProfile(dir) {
  if (process.platform !== "win32") return [];
  const name = basename(dir);
  const script = [
    "$needle = $env:ZUNO_PROFILE_NEEDLE",
    "if (-not $needle) { exit 0 }",
    "$spared = @($env:ZUNO_PROTECTED_PIDS -split ',' | " +
      "Where-Object { $_ -ne '' } | ForEach-Object { [int]$_ })",
    "$held = Get-CimInstance Win32_Process | " +
      "Where-Object { $_.ProcessId -ne $PID -and $spared -notcontains $_.ProcessId -and " +
      "$_.CommandLine -and $_.CommandLine.Contains($needle) }",
    "foreach ($process in $held) { " +
      "Stop-Process -Id $process.ProcessId -Force -ErrorAction SilentlyContinue; " +
      "$process.ProcessId }",
  ].join("\n");

  let pids = [];
  try {
    const output = execFileSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      {
        encoding: "utf8",
        timeout: 30_000,
        // The script's own output is wanted; its complaints are not.
        stdio: ["ignore", "pipe", "ignore"],
        env: {
          ...process.env,
          ZUNO_PROFILE_NEEDLE: name,
          ZUNO_PROTECTED_PIDS: [...protectedPids()].join(","),
        },
      },
    );
    pids = output
      .split(/\s+/)
      .map((piece) => Number(piece))
      .filter((pid) => Number.isInteger(pid) && pid > 0);
  } catch {
    // Best effort.
  }

  // Wait for them to let go.
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (pids.every((pid) => !isAlive(pid))) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  return pids;
}

/**
 * Deletes a directory, trying again for a while.
 *
 * The browser that used it may still be letting go of its files, and on Windows a file
 * that is still open cannot be deleted. Each attempt has to be separated by a wait: the
 * handles are released by the browser as it shuts down, and retrying in a tight loop
 * just fails the same way several times in a row.
 *
 * If it will not go, the removal continues in the background. Windows can hold a handle
 * for a good while after the process that had it has been killed, and the caller should
 * not sit there waiting for that — but the directory still has to go.
 */
export async function removeDirectoryEventually(dir, attempts = 12, waitMs = 400) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
      if (!existsSync(dir)) return true;
    } catch {
      // Still held; try again.
    }
    /*
     * After the first try, look for whatever is still holding it rather than waiting for
     * a process that has already gone and will not let go on its own.
     *
     * The search is repeated rather than done once: a browser on its way down can start a
     * replacement process — a GPU process after a crash, most often — and one sweep that
     * happened a moment before it was spawned would miss it entirely.
     */
    if (attempt >= 1) await killProcessesUsingProfile(dir);
    await new Promise((r) => setTimeout(r, waitMs));
  }

  removeInBackground(dir);
  return false;
}

/**
 * Keeps removing a directory after the caller has stopped waiting for it.
 *
 * Nothing is waiting on this, so it can take as long as it needs to — a minute or two of
 * retrying is nothing next to a hundred megabytes of somebody's browsing history left
 * behind for good.
 */
function removeInBackground(dir, totalMs = 180_000) {
  const deadline = Date.now() + totalMs;
  void (async () => {
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 2_000));
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
        if (!existsSync(dir)) return;
      } catch {
        // Still held.
      }
      await killProcessesUsingProfile(dir);
    }
    console.warn(`[zuno] could not remove ${dir} — something is still holding it`);
  })();
}
