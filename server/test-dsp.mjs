/**
 * Runs the audio DSP test page in a real browser and prints what it found.
 *
 * The page measures the WSOLA deck processor — the pitch and the length of a tone that
 * went through it — which needs a browser's audio rendering thread, so it cannot be a
 * Node test. This drives a headless Chrome over the DevTools protocol, reads the page's
 * result out of the DOM, and exits with the page's verdict.
 *
 * ```sh
 * node server/test-dsp.mjs [url]
 * ```
 */

import { launchBrowser } from "./cdp.mjs";

const PAGE_URL = process.argv[2] ?? "http://127.0.0.1:8787/audio-dsp-test.html";
const PORT = 9400 + Math.floor(Math.random() * 400);
const TIMEOUT_MS = 60_000;

async function main() {
  const browser = await launchBrowser({ url: PAGE_URL, port: PORT, match: "audio-dsp-test" });

  try {
    const deadline = Date.now() + TIMEOUT_MS;
    let output = "";
    for (;;) {
      const value = await browser.client.evaluate(
        "JSON.stringify({ title: document.title, text: (document.getElementById('out') || {}).textContent || '' })",
      );
      const parsed = JSON.parse(value ?? "{}");
      output = parsed.text ?? "";
      if (parsed.title === "zuno-dsp-ok" || parsed.title === "zuno-dsp-failed") break;
      if (Date.now() > deadline) {
        output += `\n(the test did not finish within ${TIMEOUT_MS / 1000} s)`;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }

    console.log(output.trim());
    process.exitCode = output.includes("FAIL") ? 1 : 0;
  } catch (error) {
    console.error(`The test could not run: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  } finally {
    await browser.close();
  }
}

await main();
