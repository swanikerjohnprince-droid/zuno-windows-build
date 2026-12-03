/**
 * Checks the offline store's file naming.
 *
 * A track id is not necessarily a file name. The labels' ids carry a colon —
 * `shemen:452` — and Windows does not allow a colon in a file name at all; and an id
 * that could walk out of the directory must not be able to.
 *
 * So the store escapes the characters that are illegal or dangerous, and has to be able
 * to turn the name back into the id: the app reconciles its own list of saved tracks
 * against the store's, and a name it cannot read back is a track it thinks it has lost.
 *
 * ```sh
 * node server/test-offline-store.mjs
 * ```
 */

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

const DATA_DIR = join(process.cwd(), ".zuno-data");
const OFFLINE_DIR = join(DATA_DIR, "offline-audio-v1");
const SERVER = process.env.ZUNO_SERVER ?? "http://127.0.0.1:8787";

let failures = 0;
const check = (condition, label, detail = "") => {
  if (condition) console.log(`PASS  ${label}`);
  else {
    failures += 1;
    console.log(`FAIL  ${label}${detail ? ` (${detail})` : ""}`);
  }
};

/** The ids the store has to cope with. */
const IDS = [
  "dQw4w9WgXcQ", // A YouTube id: already a fine file name.
  "shemen:452", // The label's ids carry a colon, which Windows does not allow.
  "flm:6f1c2b8e-0f6a-4f2a-9b1e-7d0c5a4f3e21",
  "track/with\\slashes",
  "..",
  "../../escape",
  "name with spaces",
  "percent%sign",
];

/** Calls one command on the companion server. */
async function ipc(cmd, args = {}) {
  const response = await fetch(`${SERVER}/__zuno/ipc`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ cmd, args }),
  });
  const text = await response.text();
  const payload = text.trim() ? JSON.parse(text.trim()) : null;
  if (payload?.error) throw new Error(payload.error);
  return payload?.result ?? null;
}

/** The files in the offline store. */
function storeFiles() {
  if (!existsSync(OFFLINE_DIR)) return [];
  return readdirSync(OFFLINE_DIR).filter((name) => name.endsWith(".bin"));
}

async function main() {
  let server = false;
  try {
    server = (await fetch(`${SERVER}/__zuno/health`)).ok;
  } catch {
    server = false;
  }

  if (!server) {
    console.log("SKIP  the companion server is not running");
    console.log("\nRESULT the offline store's naming (skipped)");
    return;
  }

  const before = new Set(storeFiles());

  /*
   * The bytes do not matter — only the name they end up under. The server's own health
   * endpoint is a URL it can fetch, and it is small.
   */
  const source = `${SERVER}/__zuno/health`;
  const saved = [];
  for (const trackId of IDS) {
    try {
      await ipc("offline_audio_save", { url: source, trackId });
      saved.push(trackId);
    } catch (error) {
      check(false, `the track "${trackId}" can be saved`, error instanceof Error ? error.message : String(error));
    }
  }
  check(saved.length === IDS.length, "every id was accepted", `${saved.length}/${IDS.length}`);

  // The store has to hand the ids back unchanged.
  const listed = await ipc("offline_audio_list", {});
  const listedIds = new Set((listed ?? []).map((entry) => entry.trackId));
  for (const trackId of saved) {
    check(listedIds.has(trackId), `the store lists "${trackId}"`);
  }

  // And it has to know it has them.
  for (const trackId of saved) {
    check(await ipc("offline_audio_has", { trackId }), `the store has "${trackId}"`);
  }

  /*
   * Every file has to be inside the store's own directory. What matters is not that the
   * name has no dots in it — `...bin` is an ordinary file name — but that it has no path
   * separator and is not a directory reference.
   */
  const added = storeFiles().filter((name) => !before.has(name));
  for (const file of added) {
    check(
      !file.includes("/") && !file.includes("\\") && file !== "." && file !== "..",
      `"${file}" is a plain file name`,
    );
  }

  // The test's own files must not be left behind.
  for (const trackId of saved) {
    await ipc("offline_audio_remove", { trackId });
  }
  const left = storeFiles().filter((name) => !before.has(name));
  check(left.length === 0, "the test's own copies are gone", left.join(", "));

  console.log(failures === 0 ? "\nRESULT the offline store's naming" : `\nRESULT ${failures} check(s) failed`);
  process.exitCode = failures === 0 ? 0 : 1;
}

await main();
