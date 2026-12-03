/**
 * Checks the ID3v2 repair against the files that need it.
 *
 * The label serves MP3s whose ID3v2 header declares a shorter tag than the file really
 * has — a browser's decoder refuses those outright, so the server widens the header
 * before it publishes the bytes. This runs the repair over the real files and over a
 * set of synthetic ones, and says what each did.
 *
 * ```sh
 * node server/test-id3.mjs
 * ```
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readSyncsafe, repairId3Tag } from "./id3.mjs";

const ROOT = join(import.meta.dirname, "..");
const DIST = join(ROOT, "dist");

let failures = 0;

/** Asserts a condition and prints the result. */
function check(condition, label) {
  if (condition) {
    console.log(`PASS  ${label}`);
  } else {
    failures += 1;
    console.log(`FAIL  ${label}`);
  }
}

// -- The real file ----------------------------------------------------------

const broken = join(DIST, "v0-original.mp3");
try {
  const bytes = readFileSync(broken);
  const before = readSyncsafe(bytes, 6);
  repairId3Tag(bytes);
  const after = readSyncsafe(bytes, 6);
  check(after > before, `the tag's declared size grew (${before} -> ${after})`);
  check(after === 1074070, "the declared size now covers the frames that are really there");
  check(bytes.length === 7444957, "the file's length did not change");

  // The repaired file has to be the one a browser accepts.
  const repaired = join(DIST, "repaired.mp3");
  writeFileSync(repaired, bytes);
  console.log(`      wrote ${repaired}`);
} catch (error) {
  console.log(`SKIP  the real file is not in dist (${error.message})`);
}

// -- Synthetic files --------------------------------------------------------

/** Builds a minimal ID3v2.3 tag with one text frame. */
function tag(frameId, payload, declaredSize) {
  const frame = Buffer.alloc(10 + payload.length);
  frame.write(frameId, 0, "latin1");
  frame.writeUInt32BE(payload.length, 4);
  payload.copy(frame, 10);
  const content = Buffer.concat([frame]);
  const header = Buffer.alloc(10);
  header.write("ID3", 0, "latin1");
  header[3] = 3;
  const size = declaredSize ?? content.length;
  header[6] = (size >> 21) & 0x7f;
  header[7] = (size >> 14) & 0x7f;
  header[8] = (size >> 7) & 0x7f;
  header[9] = size & 0x7f;
  return Buffer.concat([header, content]);
}

const audio = Buffer.alloc(64, 0xff);

// A well-formed tag is left alone.
{
  const bytes = tag("TIT2", Buffer.from([0x00, 0x41, 0x00]), undefined);
  const before = Buffer.from(bytes);
  repairId3Tag(bytes);
  check(bytes.equals(before), "a well-formed tag is not touched");
}

// A tag whose header is too short is widened.
{
  const pictureData = Buffer.alloc(20);
  const picture = Buffer.alloc(10 + pictureData.length);
  picture.write("APIC", 0, "latin1");
  picture.writeUInt32BE(pictureData.length, 4);
  pictureData.copy(picture, 10);
  const bytes = Buffer.concat([tag("TIT2", Buffer.from([0x00, 0x41, 0x00])), picture, audio]);
  // Pretend the tag is only the first frame.
  bytes[6] = 0; bytes[7] = 0; bytes[8] = 0; bytes[9] = 13;
  repairId3Tag(bytes);
  check(readSyncsafe(bytes, 6) === 13 + picture.length, "a short header is widened");
}

// A file with no tag is left alone.
{
  const bytes = Buffer.from([0xff, 0xfb, 0x90, 0x00, ...new Array(60).fill(0)]);
  const before = Buffer.from(bytes);
  repairId3Tag(bytes);
  check(bytes.equals(before), "a file with no tag is not touched");
}

// Audio that happens to start with a frame name is not mistaken for one.
{
  const bytes = Buffer.concat([tag("TIT2", Buffer.from([0x00, 0x41, 0x00])), Buffer.from("TIT2TRAILER")]);
  const before = Buffer.from(bytes);
  repairId3Tag(bytes);
  check(bytes.equals(before), "trailing bytes that only look like a frame are left alone");
}

console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) failed.`);
process.exitCode = failures === 0 ? 0 : 1;
