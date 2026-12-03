/**
 * A very small Chrome DevTools Protocol client.
 *
 * The audio engine is an `AudioWorklet`, and the app's playback path runs through a
 * companion server, a signed googlevideo URL and a decode — none of which Node can
 * exercise on its own. These tests therefore drive a real browser and read the result
 * out of the page.
 *
 * Node 22+ ships a global `WebSocket`, so this needs no dependency either.
 */

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeBrowserTree, removeDirectoryEventually } from "./browser.mjs";

/** The browsers this machine has, in the order they are preferred. */
export function findBrowser() {
  const candidates = [
    process.env.ZUNO_CHROME,
    join(process.env["ProgramFiles"] ?? "", "Google", "Chrome", "Application", "chrome.exe"),
    join(process.env["ProgramFiles(x86)"] ?? "", "Google", "Chrome", "Application", "chrome.exe"),
    join(process.env.LOCALAPPDATA ?? "", "Google", "Chrome", "Application", "chrome.exe"),
    join(process.env["ProgramFiles"] ?? "", "Microsoft", "Edge", "Application", "msedge.exe"),
    join(process.env["ProgramFiles(x86)"] ?? "", "Microsoft", "Edge", "Application", "msedge.exe"),
  ];
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  return null;
}

/** The page's target, once the browser has opened it. */
export async function findTarget(port, match) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`);
      const targets = await response.json();
      const page = targets.find((target) => target.type === "page" && target.url.includes(match));
      if (page?.webSocketDebuggerUrl) return page;
    } catch {
      // The browser is not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return null;
}

/** Connects to a target's debugger socket. */
export function connect(url) {
  const socket = new WebSocket(url);
  const pending = new Map();
  const listeners = new Map();
  let nextId = 1;

  socket.addEventListener("message", (event) => {
    let message;
    try {
      message = JSON.parse(typeof event.data === "string" ? event.data : "");
    } catch {
      return;
    }
    if (!message.id) {
      const handler = listeners.get(message.method);
      if (handler) handler(message.params);
      return;
    }
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    if (message.error) entry.reject(new Error(message.error.message ?? "CDP error"));
    else entry.resolve(message.result);
  });

  const ready = new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", () => reject(new Error("could not attach to the browser")), {
      once: true,
    });
  });

  return {
    ready,
    close: () => socket.close(),
    /** Subscribes to a protocol event, such as `Runtime.consoleAPICalled`. */
    on(method, handler) {
      listeners.set(method, handler);
      return () => listeners.delete(method);
    },
    send(method, params = {}) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        socket.send(JSON.stringify({ id, method, params }));
        setTimeout(() => {
          if (pending.has(id)) {
            pending.delete(id);
            reject(new Error(`CDP ${method} timed out`));
          }
        }, 30_000);
      });
    },
    /** Evaluates an expression in the page and returns its value. */
    async evaluate(expression) {
      const result = await this.send("Runtime.evaluate", {
        expression,
        returnByValue: true,
        awaitPromise: true,
      });
      if (result.exceptionDetails) {
        throw new Error(result.exceptionDetails.exception?.description ?? "the page threw");
      }
      return result.result?.value;
    },
  };
}

/**
 * Where the throwaway browser profiles go.
 *
 * A profile is around eighty megabytes, so these have to live somewhere that is both
 * writable and swept up afterwards. The parent directory is created on demand, because
 * the test harness may be the first thing to use it.
 */
function profileRoot() {
  const root = process.env.ZUNO_TEST_TEMP ?? join(tmpdir(), "opencode");
  mkdirSync(root, { recursive: true });
  return root;
}

/**
 * Removes the profiles that earlier runs left behind.
 *
 * A profile that is being used right now cannot be removed, so only the ones old enough
 * to belong to a finished run are touched. Without this, one run that could not delete
 * its profile — a browser that had not let go of its files yet — would cost eighty
 * megabytes for every run after it.
 */
export async function sweepStaleTestProfiles(maxAgeMs = 60 * 60 * 1000) {
  const root = profileRoot();
  let names;
  try {
    names = readdirSync(root);
  } catch {
    return;
  }
  const now = Date.now();
  for (const name of names) {
    if (!name.startsWith("zuno-test-")) continue;
    const dir = join(root, name);
    try {
      if (now - statSync(dir).mtimeMs < maxAgeMs) continue;
    } catch {
      continue;
    }
    await removeDirectoryEventually(dir, 3);
  }
}

/**
 * Opens a page in a browser and attaches to it.
 *
 * The browser is given a throwaway profile, so nothing it does touches the user's own
 * Chrome: no logins, no history, no extensions.
 */
export async function launchBrowser({ url, port, match = url, extraArgs = [] }) {
  const browser = findBrowser();
  if (!browser) {
    throw new Error("No Chrome or Edge found. Set ZUNO_CHROME to a browser executable.");
  }

  const profile = mkdtempSync(join(profileRoot(), "zuno-test-"));
  const child = spawn(
    browser,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--no-first-run",
      "--no-default-browser-check",
      `--user-data-dir=${profile}`,
      `--remote-debugging-port=${port}`,
      ...extraArgs,
      url,
    ],
    { stdio: "ignore" },
  );

  let client = null;
  try {
    const target = await findTarget(port, match);
    if (!target) throw new Error("the browser never opened the page");
    client = connect(target.webSocketDebuggerUrl);
    await client.ready;
  } catch (error) {
    await close();
    throw error;
  }

  return { client, close };

  /**
   * Closes the browser and removes its profile.
   *
   * The whole process tree has to go, not just the parent: the renderers hold files in
   * the profile, and a profile that is still open cannot be deleted on Windows. Each
   * browser is around eighty megabytes of profile, so one left behind per test run adds
   * up quickly.
   */
  async function close() {
    try {
      client?.close();
    } catch {
      // Already closed.
    }
    await closeBrowserTree(child.pid);
    await removeDirectoryEventually(profile);
  }
}
