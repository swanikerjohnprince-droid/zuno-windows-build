/**
 * Measures the browser half of the web build's playback path.
 *
 * The companion server can download a track perfectly well — that has been true since the
 * beginning. What was not measured is the rest: the browser fetching the published body
 * back over loopback, and the browser's own decoder turning it into an `AudioBuffer`.
 * Both are on the critical path of "press play", and both can stall without the server
 * ever knowing.
 *
 * ```sh
 * node server/test-web-decode.mjs [shemenId ...]
 * ```
 */

import { launchBrowser } from "./cdp.mjs";
import { ipc } from "./ipc.mjs";

const SERVER = process.env.ZUNO_SERVER ?? "http://127.0.0.1:8787";
const LABEL = "https://shemenmusic.com";
const PORT = 9600 + Math.floor(Math.random() * 300);

/** The `/download/<n>` id for each index id, from the label's own row html. */
async function downloadIds() {
  const rows = await fetch(`${LABEL}/_search/rows-en.json`).then((r) => r.json());
  const map = new Map();
  for (const [id, html] of Object.entries(rows.rows ?? {})) {
    const match = String(html).match(/href="\/download\/(\d+)"/);
    if (match) map.set(Number(id), Number(match[1]));
  }
  return map;
}

/** Asks the companion server to download a track and publish it. */
async function publish(trackId, url) {
  const started = Date.now();
  const result = await ipc(
    "fetch_audio_source",
    { url, trackId },
    /*
     * Generous on purpose. The server gives a stalled connection a minute and then tries
     * again, and a whole attempt may run for ten minutes, so the server's own worst case
     * is twenty minutes. A deadline shorter than that would cut the test off while the
     * server was still working, and report a timeout where the truth is "the label is
     * slow today".
     */
    { signal: AbortSignal.timeout(30 * 60_000) },
  );
  return { ...result, downloadMs: Date.now() - started };
}

async function main() {
  const ids = process.argv.slice(2).map(Number);
  // One short track and one long one: the long one is the case that matters, because a
  // decoded track is four bytes per sample per channel and a long one is hundreds of
  // megabytes.
  const wanted = ids.length ? ids : [444, 345];
  const mapping = await downloadIds();

  let failures = 0;
  for (const id of wanted) {
    const downloadId = mapping.get(id) ?? id;
    const published = await publish(`shemen:${id}`, `${LABEL}/download/${downloadId}`);
    console.log(
      `\n=== shemen:${id} — ${(published.byteLength / 1e6).toFixed(1)} MB, `
      + `downloaded in ${(published.downloadMs / 1000).toFixed(1)}s ===`,
    );

    /*
     * A fresh browser for each track. A decoded track is four bytes per sample per
     * channel — a quarter of a gigabyte for a long one — and three of those in one
     * renderer is enough to take the renderer down. The app itself keeps only what fits
     * (see the cache's byte limit); this test is deliberately not so careful, so it uses a
     * fresh page each time.
     */
    const browser = await launchBrowser({
      url: "about:blank",
      port: PORT + wanted.indexOf(id),
      match: "about:blank",
    });
    try {
      await browser.client.send("Runtime.enable");
      await browser.client.send("Page.enable");
      await browser.client.send("Page.navigate", { url: `${SERVER}/` });
      // The page has to be loaded before a script can run in it.
      await new Promise((r) => setTimeout(r, 1500));

      const result = await browser.client.evaluate(
        `(async () => {
           const url = ${JSON.stringify(published.url)};
           const started = performance.now();
           const response = await fetch(url);
           const fetched = performance.now();
           if (!response.ok) return JSON.stringify({ error: "HTTP " + response.status });
           const bytes = await response.arrayBuffer();
           const fetchedBytes = performance.now();
           // Read the length before decoding: decodeAudioData detaches the buffer it is
           // given, and a detached buffer reports a length of zero.
           const byteLength = bytes.byteLength;
           const context = new AudioContext();
           const buffer = await context.decodeAudioData(bytes);
           const decoded = performance.now();
           await context.close();
           return JSON.stringify({
             http: response.status,
             contentType: response.headers.get("content-type"),
             byteLength,
             fetchMs: Math.round(fetched - started),
             readMs: Math.round(fetchedBytes - fetched),
             decodeMs: Math.round(decoded - fetchedBytes),
             duration: buffer.duration,
             channels: buffer.numberOfChannels,
             sampleRate: buffer.sampleRate,
             pcmBytes: buffer.length * buffer.numberOfChannels * 4,
           });
         })()`,
      );

      const report = JSON.parse(result ?? "{}");
      if (report.error) {
        failures += 1;
        console.log(`  FAIL  ${report.error}`);
        continue;
      }
      console.log(`  fetch   ${report.fetchMs} ms (HTTP ${report.http}, ${report.contentType})`);
      console.log(`  read    ${report.readMs} ms (${report.byteLength} bytes)`);
      console.log(`  decode  ${report.decodeMs} ms`);
      console.log(
        `  buffer  ${report.duration.toFixed(1)} s, ${report.channels} channels at ${report.sampleRate} Hz `
        + `(${(report.pcmBytes / 1e6).toFixed(0)} MB of audio)`,
      );
    } catch (error) {
      failures += 1;
      console.log(`  FAIL  ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      await browser.close();
    }
  }

  console.log(
    failures === 0
      ? "\nRESULT the browser fetches and decodes every track"
      : `\nRESULT ${failures} check(s) failed`,
  );
  process.exitCode = failures === 0 ? 0 : 1;
}

await main();
