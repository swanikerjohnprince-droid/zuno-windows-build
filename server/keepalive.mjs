/**
 * Keeping a long request alive.
 *
 * A command can take minutes: downloading a track from the label is somebody else's
 * bandwidth, and the label's is slow and erratic. A client that has heard nothing for
 * five minutes gives up on it — Chrome's and Node's timeouts are both on the silence,
 * not on the work — and a download that completes successfully after the client has
 * given up is a download the app never hears about.
 *
 * So the response says it is alive while the work goes on. The heartbeat is a newline,
 * which JSON ignores, so the answer is still exactly the JSON it always was.
 */

/** How long a command may run before the response is flushed, in milliseconds. */
export const FLUSH_AFTER_MS = positiveNumber(process.env.ZUNO_IPC_FLUSH_MS, 30_000);

/** How often the heartbeat goes out after that, in milliseconds. */
export const KEEPALIVE_MS = positiveNumber(process.env.ZUNO_IPC_KEEPALIVE_MS, 15_000);

/**
 * Reads a number out of the environment.
 *
 * A setting that is not a number is not a setting: `setTimeout` treats a `NaN` delay as
 * zero, which would flush every answer the instant it started and change the status of
 * every command that failed.
 */
function positiveNumber(value, fallback) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return parsed;
}

/**
 * Holds a response open while a command runs.
 *
 * The status is decided before the command finishes, so a command that fails after the
 * flush reports its failure in the body rather than in the status. The client reads the
 * body either way.
 *
 * Returns a `finish` that writes the answer and stops the heartbeat.
 */
export function holdResponse(response, { flushAfterMs = FLUSH_AFTER_MS, keepaliveMs = KEEPALIVE_MS } = {}) {
  let heartbeat = null;
  let finished = false;

  /*
   * A client that has gone away is not an error worth stopping for, and the write that
   * finds out is not even a throw: it is an event on the response, which would take the
   * whole server down if nothing was listening for it.
   */
  response.on("error", () => {});

  const write = (chunk) => {
    if (finished || response.writableEnded || response.destroyed) return;
    try {
      response.write(chunk);
    } catch {
      // The client has gone; there is nobody left to tell.
    }
  };

  const flush = setTimeout(() => {
    if (finished || response.writableEnded || response.destroyed) return;
    response.writeHead(200, { "content-type": "application/json" });
    write("\n");
    heartbeat = setInterval(() => write("\n"), keepaliveMs);
  }, flushAfterMs);

  const stop = () => {
    clearTimeout(flush);
    if (heartbeat) clearInterval(heartbeat);
    heartbeat = null;
  };

  return {
    /** Writes the answer. The status is ignored if the response has already been flushed. */
    finish(status, body) {
      if (finished) return;
      finished = true;
      stop();
      const text = JSON.stringify(body);
      if (response.headersSent) {
        response.end(text);
        return;
      }
      response.writeHead(status, { "content-type": "application/json" });
      response.end(text);
    },

    /** Stops the heartbeat without writing an answer — for when the client has gone. */
    abandon() {
      finished = true;
      stop();
    },
  };
}
