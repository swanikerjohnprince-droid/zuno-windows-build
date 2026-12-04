/**
 * Checks that a server with an access key is only usable by somebody holding it.
 *
 * A server in the cloud is on the internet. It holds a YouTube session, a Discord
 * socket and a Last.fm session, and it will fetch and stream anything it is asked to.
 * So every request under `/__zuno/` has to carry the key, and everything else — the
 * page itself, the bundle, the icons — is open, because a key in the page's own URL
 * would only be in the way.
 *
 * The health check is the odd one out: a platform's uptime check has nowhere to put a
 * key, so it answers without one, and says less when it does.
 *
 * ```sh
 * node server/test-access-key.mjs
 * ```
 */

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

const ROOT = resolve(import.meta.dirname, "..");
const SERVER = join(ROOT, "server", "index.mjs");
const KEY = "test-key-0123456789";

let failures = 0;
const check = (condition, label, detail = "") => {
  if (condition) console.log(`PASS  ${label}`);
  else {
    failures += 1;
    console.log(`FAIL  ${label}${detail ? ` (${detail})` : ""}`);
  }
};

/** The port to use — a free one, so the test never fights the real server. */
async function freePort() {
  const { createServer } = await import("node:net");
  return new Promise((resolvePromise) => {
    const probe = createServer();
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolvePromise(port));
    });
  });
}

/** Waits for the server to answer. */
async function waitForServer(base, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const response = await fetch(`${base}/__zuno/health`);
      if (response.ok) return true;
    } catch {
      // Not up yet.
    }
    if (Date.now() > deadline) return false;
    await new Promise((r) => setTimeout(r, 250));
  }
}

async function main() {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;

  // A throwaway state folder, so the test does not touch the real one.
  const dataDir = mkdtempSync(join(tmpdir(), "zuno-access-key-"));

  const server = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    stdio: ["ignore", "ignore", "inherit"],
    env: {
      ...process.env,
      ZUNO_HOST: "127.0.0.1",
      ZUNO_PORT: String(port),
      ZUNO_ACCESS_KEY: KEY,
      ZUNO_DATA_DIR: dataDir,
    },
  });

  try {
    if (!(await waitForServer(base))) {
      console.log("FAIL  the server with a key did not start");
      failures += 1;
      return;
    }

    // -- The health check ----------------------------------------------------
    const health = await fetch(`${base}/__zuno/health`);
    const healthBody = await health.json();
    check(health.status === 200, "the health check answers without a key", `${health.status}`);
    check(healthBody?.ok === true, "the health check says it is up", JSON.stringify(healthBody));
    check(
      healthBody?.signedIn === undefined,
      "the health check says less when the key is missing",
      JSON.stringify(healthBody),
    );

    // -- A command without the key -------------------------------------------
    const noKey = await fetch(`${base}/__zuno/ipc`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ cmd: "desktop_environment", args: {} }),
    });
    check(noKey.status === 401, "a command without the key is refused", `${noKey.status}`);

    // -- A command with the wrong key ----------------------------------------
    const wrongKey = await fetch(`${base}/__zuno/ipc`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-zuno-key": "wrong" },
      body: JSON.stringify({ cmd: "desktop_environment", args: {} }),
    });
    check(wrongKey.status === 401, "a command with the wrong key is refused", `${wrongKey.status}`);

    // -- A command with the key ----------------------------------------------
    const withKey = await fetch(`${base}/__zuno/ipc`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-zuno-key": KEY },
      body: JSON.stringify({ cmd: "desktop_environment", args: {} }),
    });
    const withKeyBody = await withKey.text();
    check(withKey.status === 200, "a command with the key is allowed", `${withKey.status}`);
    check(
      withKeyBody.trim().startsWith("{"),
      "the command answers with its result",
      withKeyBody.slice(0, 120),
    );

    // -- The event stream -----------------------------------------------------
    /*
     * An `EventSource` cannot send a header of its own, so the key goes in the query
     * string there — and only there.
     *
     * The stream never ends, so it is read with `http` and the status taken off the
     * response head, then the socket is cut.
     */
    const streamStatus = (path) =>
      new Promise((resolvePromise) => {
        const request = http.get(
          `${base}${path}`,
          { headers: { accept: "text/event-stream" } },
          (response) => {
            const status = response.statusCode;
            response.destroy();
            resolvePromise(status);
          },
        );
        request.on("error", () => resolvePromise(0));
        request.setTimeout(4_000, () => {
          request.destroy();
          resolvePromise(0);
        });
      });

    const eventsWithKey = await streamStatus(
      `/__zuno/events?key=${encodeURIComponent(KEY)}`,
    );
    check(eventsWithKey === 200, "the event stream accepts the key in the query", `${eventsWithKey}`);

    const eventsNoKey = await streamStatus("/__zuno/events");
    check(eventsNoKey === 401, "the event stream refuses a caller with no key", `${eventsNoKey}`);

    const eventsWrongKey = await streamStatus("/__zuno/events?key=wrong");
    check(
      eventsWrongKey === 401,
      "the event stream refuses a wrong key",
      `${eventsWrongKey}`,
    );

    // -- The page itself ------------------------------------------------------
    /*
     * The bundle is open. A key in the page's own address would be in the way for
     * everybody, including the person who owns the server.
     */
    const page = await fetch(`${base}/`);
    check(page.status === 200, "the page itself is served without a key", `${page.status}`);
    check(
      (page.headers.get("content-type") ?? "").includes("text/html"),
      "the page is a page",
      String(page.headers.get("content-type")),
    );
  } finally {
    server.kill();
    if (existsSync(dataDir)) rmSync(dataDir, { recursive: true, force: true });
  }

  console.log(
    failures === 0
      ? "\nRESULT the key guards the server"
      : `\nRESULT ${failures} check(s) failed`,
  );
  process.exitCode = failures === 0 ? 0 : 1;
}

await main();
