/**
 * Runs the browser tests.
 *
 * Three of the app's behaviours can only be checked in a browser: the Web Audio worklet,
 * the browser's decoder, and the whole app playing a track. Each has a test script under
 * `server/`, and each needs the companion server running — so this starts it, runs them
 * in turn, and stops it again.
 *
 * ```sh
 * npm run test:web
 * ```
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const SERVER = join(ROOT, "server", "index.mjs");
const HOST = "127.0.0.1";
const PORT = Number(process.env.ZUNO_PORT ?? 8787);

/** The tests, in the order they should run. */
const TESTS = [
  ["the ID3v2 repair", "server/test-id3.mjs", []],
  ["the audio worklet", "server/test-dsp.mjs", []],
  ["the long answer", "server/test-ipc-keepalive.mjs", []],
  ["the access key", "server/test-access-key.mjs", []],
  ["the installable app", "server/test-pwa.mjs", []],
  ["the sign-in cleanup", "server/test-signin-cleanup.mjs", []],
  ["the offline store", "server/test-offline-store.mjs", []],
  ["the download progress", "server/test-download-progress.mjs", []],
  /*
   * The short track only. The long one is the interesting case — a decoded track is
   * four bytes per sample per channel, so a long one is hundreds of megabytes — but it
   * is twenty megabytes to download at the label's own pace, and the suite is already
   * at the mercy of that pace. Run `node server/test-web-decode.mjs` by hand for both.
   */
  ["the browser's decoder", "server/test-web-decode.mjs", ["444"]],
  ["the whole app", "server/test-app.mjs", []],
];

/** The exit code of the companion server, once it has stopped. */
let serverExit = null;

/** Runs a script and resolves with its exit code. */
function run(script, args) {
  return new Promise((resolvePromise) => {
    const child = spawn(process.execPath, [join(ROOT, script), ...args], {
      cwd: ROOT,
      stdio: "inherit",
    });
    child.on("exit", (code) => resolvePromise(code ?? 1));
  });
}

/** Waits for the server to answer. */
async function waitForServer(timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (serverExit !== null) {
      throw new Error(
        `The companion server stopped before the tests could run (exit code ${serverExit}). `
        + "The port is probably already in use — stop the other server and try again.",
      );
    }
    try {
      const response = await fetch(`http://${HOST}:${PORT}/__zuno/health`);
      if (response.ok) return true;
    } catch {
      // Not up yet.
    }
    if (Date.now() > deadline) return false;
    await new Promise((r) => setTimeout(r, 250));
  }
}

/**
 * Waits for the port to be free.
 *
 * A server that is still shutting down holds the port, and the one this script starts
 * then fails to bind — which shows up much later as a test that cannot load the app.
 */
async function waitForFreePort(timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let busy = false;
    try {
      await fetch(`http://${HOST}:${PORT}/__zuno/health`, {
        signal: AbortSignal.timeout(1000),
      });
      busy = true;
    } catch {
      busy = false;
    }
    if (!busy) return true;
    if (Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

async function main() {
  if (!existsSync(join(ROOT, "dist", "index.html"))) {
    console.log("[zuno] the bundle is missing — building it first");
    const build = spawn(process.execPath, [join(ROOT, "node_modules", "vite", "bin", "vite.js"), "build", "--config", "vite.config.web.ts"], {
      cwd: ROOT,
      stdio: "inherit",
    });
    await new Promise((r) => build.on("exit", r));
  }

  if (!(await waitForFreePort())) {
    console.error(
      `Something is still listening on ${HOST}:${PORT}. Stop it and try again.`,
    );
    process.exitCode = 1;
    return;
  }

  const server = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    stdio: ["ignore", "ignore", "inherit"],
    env: { ...process.env, ZUNO_HOST: HOST, ZUNO_PORT: String(PORT) },
  });
  server.on("exit", (code) => {
    serverExit = code ?? 0;
  });

  let failures = 0;
  try {
    if (!(await waitForServer())) {
      console.error("The companion server did not start.");
      process.exitCode = 1;
      return;
    }

    // Clear out the throwaway browser profiles an earlier run left behind.
    const { sweepStaleTestProfiles } = await import(
      new URL("../server/cdp.mjs", import.meta.url).href
    );
    await sweepStaleTestProfiles();

    for (const [name, script, args] of TESTS) {
      console.log(`\n=== ${name} ===`);
      const code = await run(script, args);
      if (code !== 0) failures += 1;
    }
  } finally {
    server.kill();
  }

  console.log(failures === 0 ? "\nAll the browser tests passed." : `\n${failures} test(s) failed.`);
  process.exitCode = failures === 0 ? 0 : 1;
}

await main();
