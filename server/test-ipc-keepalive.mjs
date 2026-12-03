/**
 * Checks that a long command's answer still arrives.
 *
 * A command can take minutes — a track download is somebody else's bandwidth, and the
 * label's is slow and erratic. Chrome and Node both give up on a request that has said
 * nothing for five minutes, so the server holds the response open and says it is alive
 * while the work goes on.
 *
 * The heartbeat is a newline, and the answer is JSON, so the body the client reads
 * starts with newlines. This checks that the answer still parses, that the status is
 * right, and that the heartbeats really do go out.
 *
 * ```sh
 * node server/test-ipc-keepalive.mjs
 * ```
 */

import { createServer } from "node:http";

import { holdResponse } from "./keepalive.mjs";

let failures = 0;
const check = (condition, label, detail = "") => {
  if (condition) console.log(`PASS  ${label}`);
  else {
    failures += 1;
    console.log(`FAIL  ${label}${detail ? ` (${detail})` : ""}`);
  }
};

/** A server that holds its responses open the way the companion server does. */
function startServer(flushAfterMs, keepaliveMs) {
  const server = createServer(async (request, response) => {
    const held = holdResponse(response, { flushAfterMs, keepaliveMs });
    const params = new URL(request.url, "http://localhost").searchParams;
    // The client going away is the response's "close", not the request's: a request's
    // "close" means its body has been read, which has already happened by now.
    response.on("close", () => held.abandon());
    const wait = Number(params.get("wait") ?? 0);
    await new Promise((r) => setTimeout(r, wait));
    if (params.get("fail")) {
      held.finish(500, { error: "the command failed" });
      return;
    }
    held.finish(200, { result: { ok: true } });
  });
  return new Promise((resolvePromise) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolvePromise({ server, base: `http://127.0.0.1:${port}` });
    });
  });
}

async function main() {
  /*
   * A short flush and a short heartbeat, so the test does not take five minutes to
   * find out what it wants to know.
   */
  const { server, base } = await startServer(150, 100);
  try {
    // A command that finishes before the flush: the status is still the real one.
    const quick = await fetch(`${base}/?wait=0`);
    const quickBody = await quick.text();
    check(quick.status === 200, "a quick answer has its status", `${quick.status}`);
    check(
      quickBody.trim() === JSON.stringify({ result: { ok: true } }),
      "a quick answer is exactly the JSON",
      quickBody,
    );

    // A command that runs past the flush: the body is padded with heartbeats.
    const slow = await fetch(`${base}/?wait=600`);
    const slowBody = await slow.text();
    check(slow.status === 200, "a slow answer has its status", `${slow.status}`);
    check(
      slowBody.startsWith("\n"),
      "a slow answer is padded with heartbeats",
      JSON.stringify(slowBody.slice(0, 12)),
    );
    check(
      slowBody.split("\n").length - 1 >= 3,
      "the heartbeats kept going while the command ran",
      `${slowBody.split("\n").length - 1} newlines`,
    );
    check(
      slowBody.trim() === JSON.stringify({ result: { ok: true } }),
      "a slow answer still parses as the same JSON",
      slowBody.trim(),
    );

    // And the client's own parsing — the one the bridge uses.
    const parsed = JSON.parse(slowBody.trim());
    check(parsed.result?.ok === true, "the answer is the answer", JSON.stringify(parsed));

    /*
     * A command that fails after the flush reports the failure in the body: the status
     * was decided before the command finished, and by then it had already gone out.
     */
    const failed = await fetch(`${base}/?wait=600&fail=1`);
    const failedBody = await failed.text();
    check(failed.status === 200, "a failed slow command keeps the flushed status", `${failed.status}`);
    check(
      JSON.parse(failedBody.trim()).error === "the command failed",
      "a failed slow command says what went wrong in the body",
      failedBody.trim(),
    );

    // And a failure before the flush still gets its own status.
    const failedQuick = await fetch(`${base}/?wait=0&fail=1`);
    check(failedQuick.status === 500, "a failed quick command has the failing status", `${failedQuick.status}`);
  } finally {
    server.close();
  }

  console.log(
    failures === 0 ? "\nRESULT a long answer still arrives" : `\nRESULT ${failures} check(s) failed`,
  );
  process.exitCode = failures === 0 ? 0 : 1;
}

await main();
