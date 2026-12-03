/**
 * Tries `decodeAudioData` on a list of files, in a real browser.
 *
 * Some of the label's MP3s carry a malformed ID3v2 tag, and a browser's decoder refuses
 * them where a desktop decoder shrugs and plays them. This drives a headless Chrome and
 * reports what each file did, so a mitigation can be written against a fact rather than
 * a guess.
 *
 * The files have to be reachable from the companion server, so they are dropped in the
 * folder it serves.
 *
 * ```sh
 * node server/test-decode.mjs v0-original.mp3 v1-no-tag.mp3
 * ```
 */

import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { launchBrowser } from "./cdp.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const DIST = join(ROOT, "dist");
const PAGE = join(HERE, "decode-test.html");

const PAGE_URL = "http://127.0.0.1:8787/__decode-test.html";
const PORT = 9800 + Math.floor(Math.random() * 400);
const names = process.argv.slice(2);

async function main() {
  mkdirSync(DIST, { recursive: true });
  copyFileSync(PAGE, join(DIST, "__decode-test.html"));

  const query = names.map((name) => `f=${encodeURIComponent(name)}`).join("&");
  const pageUrl = `${PAGE_URL}?${query}`;
  const browser = await launchBrowser({ url: pageUrl, port: PORT, match: "__decode-test" });

  try {
    await browser.client.send("Page.enable");

    const deadline = Date.now() + 300_000;
    let output = "";
    for (;;) {
      const value = await browser.client.evaluate(
        "JSON.stringify({ title: document.title, text: (document.getElementById('out') || {}).textContent || '' })",
      );
      const parsed = JSON.parse(value ?? "{}");
      output = parsed.text ?? "";
      if (parsed.title === "zuno-decode-done") break;
      if (Date.now() > deadline) {
        output += "\n(the test did not finish in time)";
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }

    console.log(output.trim());
  } catch (error) {
    console.error(`The test could not run: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  } finally {
    await browser.close();
  }
}

await main();
