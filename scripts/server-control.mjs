/**
 * Starts or stops the companion server as a detached background process.
 *
 * The web app needs the companion server to be running for as long as it is in use, and
 * a browser tab is not a good place to keep it: closing the tab should not close the
 * backend, and the backend should survive the terminal that started it.
 *
 * ```sh
 * npm run web:start    # start it in the background
 * npm run web:stop     # stop it again
 * npm run web:status   # is it running?
 * ```
 *
 * On Windows the process is started detached and its id is written to
 * `.zuno-data/server.pid`. Elsewhere it is started with `nohup` and the same file is
 * used.
 */

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const DATA_DIR = join(ROOT, ".zuno-data");
const PID_FILE = join(DATA_DIR, "server.pid");
const OUT_LOG = join(DATA_DIR, "server.out.log");
const ERR_LOG = join(DATA_DIR, "server.err.log");
const SERVER = join(ROOT, "server", "index.mjs");

const action = process.argv[2] ?? "start";

/** The port the server is configured to use. */
const PORT = Number(process.env.ZUNO_PORT ?? 8787);
const HOST = process.env.ZUNO_HOST ?? "127.0.0.1";

mkdirSync(DATA_DIR, { recursive: true });

/** Whether a process with this id is alive. */
function isAlive(pid) {
  if (!pid) return false;
  try {
    // A signal of zero asks whether the process exists without touching it.
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The pid of the running server, if there is one. */
function runningPid() {
  if (!existsSync(PID_FILE)) return null;
  const pid = Number(readFileSync(PID_FILE, "utf8").trim());
  if (!Number.isFinite(pid) || !isAlive(pid)) return null;
  return pid;
}

function stop() {
  const pid = runningPid();
  if (!pid) {
    console.log("[zuno] the companion server is not running");
    rmSync(PID_FILE, { force: true });
    return;
  }
  if (process.platform === "win32") {
    // The browser it may have opened has to go with it.
    spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // Already gone.
    }
  }
  rmSync(PID_FILE, { force: true });
  console.log(`[zuno] the companion server (pid ${pid}) has stopped`);
}

async function start() {
  if (runningPid()) {
    console.log(`[zuno] the companion server is already running (pid ${runningPid()})`);
    return;
  }

  const env = { ...process.env, ZUNO_HOST: HOST, ZUNO_PORT: String(PORT) };

  let child;
  if (process.platform === "win32") {
    child = spawn(process.execPath, [SERVER], {
      cwd: ROOT,
      env,
      detached: true,
      stdio: ["ignore", "ignore", "ignore"],
      windowsHide: true,
    });
  } else {
    child = spawn("nohup", [process.execPath, SERVER], {
      cwd: ROOT,
      env,
      detached: true,
      stdio: ["ignore", "ignore", "ignore"],
    });
  }
  child.unref();

  if (child.pid) writeFileSync(PID_FILE, String(child.pid), "utf8");

  // Wait for it to answer, so the message is true when it is printed.
  const deadline = Date.now() + 20_000;
  for (;;) {
    try {
      const response = await fetch(`http://${HOST}:${PORT}/__zuno/health`);
      if (response.ok) {
        console.log(`[zuno] the companion server is running on http://${HOST}:${PORT}`);
        return;
      }
    } catch {
      // Not up yet.
    }
    if (Date.now() > deadline) {
      console.error(
        `[zuno] the companion server did not answer on http://${HOST}:${PORT}. `
        + `Its output is in ${OUT_LOG}.`,
      );
      process.exitCode = 1;
      return;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
}

async function status() {
  const pid = runningPid();
  let healthy = false;
  try {
    const response = await fetch(`http://${HOST}:${PORT}/__zuno/health`);
    healthy = response.ok;
  } catch {
    healthy = false;
  }
  console.log(
    pid
      ? `[zuno] running (pid ${pid})${healthy ? "" : " — but not answering"}`
      : "[zuno] not running",
  );
  if (!healthy && pid) process.exitCode = 1;
}

if (action === "start") await start();
else if (action === "stop") stop();
else if (action === "status") await status();
else {
  console.error(`Unknown action: ${action}. Use start, stop or status.`);
  process.exitCode = 1;
}
