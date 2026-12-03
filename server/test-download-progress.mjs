/**
 * Checks that a download reports its progress, and that the report matches what the
 * frontend expects.
 *
 * The label's throughput swings between 70 kB/s and 1.3 MB/s, so a track can take a minute
 * to arrive. A spinner with no number behind it is indistinguishable from a spinner that
 * will never stop, so the server pushes the progress and the page shows it.
 *
 * The payload has to match the desktop build's exactly — the frontend reads one field
 * shape and no other — which is what this checks.
 *
 * ```sh
 * node server/test-download-progress.mjs
 * ```
 */

const SERVER = process.env.ZUNO_SERVER ?? "http://127.0.0.1:8787";
const LABEL = "https://shemenmusic.com";

let failures = 0;
const check = (condition, label, detail = "") => {
  if (condition) console.log(`PASS  ${label}`);
  else {
    failures += 1;
    console.log(`FAIL  ${label}${detail ? ` (${detail})` : ""}`);
  }
};

/** Collects the server's event stream. */
function openEventStream() {
  const events = [];
  const controller = new AbortController();
  const done = fetch(`${SERVER}/__zuno/events`, { signal: controller.signal })
    .then(async (response) => {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { done: finished, value } = await reader.read();
        if (finished) break;
        buffer += decoder.decode(value, { stream: true });
        let split;
        while ((split = buffer.indexOf("\n\n")) >= 0) {
          const frame = buffer.slice(0, split);
          buffer = buffer.slice(split + 2);
          const name = frame.match(/^event: (.+)$/m)?.[1];
          const data = frame.match(/^data: (.+)$/m)?.[1];
          if (name && data) events.push({ name, payload: JSON.parse(data) });
        }
      }
    })
    .catch(() => {});

  return { events, close: () => controller.abort(), done };
}

/** The label's download id for a known track. */
async function downloadIdFor(title) {
  const index = await fetch(`${LABEL}/_search/index.json`).then((r) => r.json());
  const rows = await fetch(`${LABEL}/_search/rows-en.json`).then((r) => r.json());
  const songs = index.songs ?? index.rows ?? index;
  const song = songs.find((candidate) => candidate.t === title);
  if (!song) throw new Error(`the label has no track called "${title}"`);
  const html = String(rows.rows?.[String(song.id)] ?? "");
  const match = html.match(/href="\/download\/(\d+)"/);
  if (!match) throw new Error(`the row for "${title}" has no download link`);
  return { id: song.id, downloadId: Number(match[1]) };
}

async function main() {
  const stream = openEventStream();
  // Give the stream a moment to attach, so the first event is not missed.
  await new Promise((r) => setTimeout(r, 500));

  const track = await downloadIdFor("Rose of Sharon");
  const started = Date.now();
  const response = await fetch(`${SERVER}/__zuno/ipc`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      cmd: "fetch_audio_source",
      args: {
        url: `${LABEL}/download/${track.downloadId}`,
        trackId: `shemen:${track.id}`,
      },
    }),
    signal: AbortSignal.timeout(300_000),
  });
  const payload = await response.json();
  const seconds = ((Date.now() - started) / 1000).toFixed(1);

  if (payload.error) {
    check(false, "the track downloaded", payload.error);
    stream.close();
    return;
  }
  check(true, `the track downloaded (${(payload.result.byteLength / 1e6).toFixed(1)} MB in ${seconds}s)`);

  const progress = stream.events.filter((event) => event.name === "audio-download-progress");
  check(progress.length > 0, "the download reported its progress", `${progress.length} events`);

  if (progress.length) {
    const last = progress[progress.length - 1].payload;
    check(
      progress.every((event) => event.payload.trackId === `shemen:${track.id}`),
      "every progress event names the track",
    );
    check(
      progress.every((event) => typeof event.payload.percent === "number"),
      "every progress event carries a percentage",
    );
    check(
      progress.every((event) => event.payload.receivedBytes <= event.payload.totalBytes),
      "the byte counts are consistent",
    );
    check(last.percent === 100, "the last event is complete", `${last.percent}%`);
    check(
      progress[progress.length - 1].payload.totalBytes > 0,
      "the total was known",
      `${last.totalBytes}`,
    );
  }

  /*
   * The offline store's own progress event has to carry the same shape. It used to be
   * missing the percentage the frontend reads, so the download bar never moved.
   */
  const offlineId = `zuno-test-progress-${Date.now()}`;
  const offlineResponse = await fetch(`${SERVER}/__zuno/ipc`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      cmd: "offline_audio_save",
      args: {
        url: `${LABEL}/download/${track.downloadId}`,
        trackId: offlineId,
      },
    }),
    signal: AbortSignal.timeout(300_000),
  });
  const offlinePayload = await offlineResponse.json();
  check(!offlinePayload.error, "the offline save worked", offlinePayload.error ?? "");

  const offline = stream.events.filter((event) => event.name === "offline-download-progress");
  check(offline.length > 0, "the offline download reported its progress", `${offline.length} events`);
  if (offline.length) {
    check(
      offline.every((event) => typeof event.payload.percent === "number"),
      "every offline progress event carries a percentage",
    );
    check(
      offline.every((event) => event.payload.trackId === offlineId),
      "every offline progress event names the track",
    );
  }

  // The test's own copy must not be left in the store.
  await fetch(`${SERVER}/__zuno/ipc`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ cmd: "offline_audio_remove", args: { trackId: offlineId } }),
  });

  stream.close();
}

await main();

console.log(failures === 0 ? "\nRESULT the progress is reported" : `\nRESULT ${failures} check(s) failed`);
process.exitCode = failures === 0 ? 0 : 1;
