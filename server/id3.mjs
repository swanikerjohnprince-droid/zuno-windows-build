/**
 * Repairs malformed ID3v2 tags.
 *
 * Some of the label's MP3s carry two cover-art frames and a header whose size field only
 * covers the first of them. A desktop decoder shrugs and plays the file; a browser's
 * decoder reads exactly the declared number of bytes, takes the second picture for audio,
 * and refuses the whole file with "Unable to decode audio data".
 *
 * The repair is to widen the header's size field to the end of the frames that are really
 * there. It changes four bytes and nothing else: the file's length, its audio and its
 * metadata are untouched.
 */

/**
 * The frame identifiers an ID3v2 tag may hold.
 *
 * Only these are believed when a tag turns out to be longer than it says: audio data
 * that happens to start with four capital letters must never be mistaken for a frame.
 */
const KNOWN_ID3_FRAMES = new Set([
  "AENC", "APIC", "COMM", "COMR", "ENCR", "EQUA", "ETCO", "GEOB", "GRID", "LINK",
  "MCDI", "MLLT", "OWNE", "PRIV", "PCNT", "POPM", "POSS", "RBUF", "RVAD", "RVRB",
  "SYLT", "SYTC", "TALB", "TBPM", "TCOM", "TCON", "TCOP", "TDAT", "TDLY", "TENC",
  "TEXT", "TFLT", "TIME", "TIT1", "TIT2", "TIT3", "TKEY", "TLAN", "TLEN", "TMED",
  "TMOO", "TOAL", "TOFN", "TOLY", "TOPE", "TORY", "TOWN", "TPE1", "TPE2", "TPE3",
  "TPE4", "TPOS", "TPRO", "TPUB", "TRCK", "TRDA", "TRSN", "TRSO", "TSIZ", "TSOA",
  "TSOP", "TSOT", "TSRC", "TSSE", "TSST", "TYER", "TXXX", "UFID", "USER", "USLT",
  "WCOM", "WCOP", "WOAF", "WOAR", "WOAS", "WORS", "WPAY", "WPUB", "WXXX",
]);

/** The three-character identifiers ID3v2.2 uses (its frames have three-character names). */
const KNOWN_ID3V22_FRAMES = new Set([
  "TT2", "TP1", "TP2", "TP3", "TP4", "TAL", "TRK", "TYE", "TDA", "TIM", "TRD",
  "TBP", "TMT", "TXT", "TXX", "COM", "ULT", "PIC", "GEO", "CNT", "POP", "BUF",
  "CRA", "CRM", "ETC", "EQU", "LNK", "MCI", "MLL", "RVA", "RVR", "SLT", "STC",
]);

/** Reads a syncsafe 32-bit integer (seven bits per byte). */
export function readSyncsafe(bytes, at) {
  return (
    ((bytes[at] & 0x7f) << 21) |
    ((bytes[at + 1] & 0x7f) << 14) |
    ((bytes[at + 2] & 0x7f) << 7) |
    (bytes[at + 3] & 0x7f)
  );
}

/** Writes a syncsafe 32-bit integer. */
export function writeSyncsafe(bytes, at, value) {
  bytes[at] = (value >> 21) & 0x7f;
  bytes[at + 1] = (value >> 14) & 0x7f;
  bytes[at + 2] = (value >> 7) & 0x7f;
  bytes[at + 3] = value & 0x7f;
}

/**
 * Walks the frames of an ID3v2 tag.
 *
 * @param {Buffer} bytes The file's bytes.
 * @param {number} start The offset the first frame begins at.
 * @param {number} limit The offset the walk may not pass.
 * @returns {Array<{ id: string, start: number, end: number }>} The frames found.
 */
export function readId3Frames(bytes, start, limit) {
  const version = bytes[3];
  const v22 = version === 2;
  const idLength = v22 ? 3 : 4;
  const sizeLength = v22 ? 3 : 4;
  const headerLength = idLength + sizeLength + (v22 ? 0 : 2);
  const known = v22 ? KNOWN_ID3V22_FRAMES : KNOWN_ID3_FRAMES;

  const frames = [];
  let at = start;
  while (at < limit) {
    if (at + headerLength > bytes.length) break;
    const id = bytes.slice(at, at + idLength).toString("latin1");
    if (!known.has(id)) break;

    let size;
    if (v22) {
      size = (bytes[at + 3] << 16) | (bytes[at + 4] << 8) | bytes[at + 5];
    } else if (version === 4) {
      // ID3v2.4's frame sizes are syncsafe, but some encoders write plain ones.
      const syncsafe = readSyncsafe(bytes, at + 4);
      const plain = bytes.readUInt32BE(at + 4);
      size = syncsafe > 0 ? syncsafe : plain;
    } else {
      size = bytes.readUInt32BE(at + 4);
    }
    if (!size || at + headerLength + size > bytes.length) break;

    const end = at + headerLength + size;
    frames.push({ id, start: at, end });
    at = end;
  }
  return frames;
}

/**
 * Repairs an ID3v2 tag that is longer than the size its header declares.
 *
 * @param {Buffer} bytes The file's bytes. Repaired in place.
 * @returns {Buffer} The same bytes, with the header corrected if it needed correcting.
 */
export function repairId3Tag(bytes) {
  if (!bytes || bytes.length < 10) return bytes;
  if (bytes.slice(0, 3).toString("latin1") !== "ID3") return bytes;

  const version = bytes[3];
  if (version < 2 || version > 4) return bytes;

  const declaredSize = readSyncsafe(bytes, 6);
  const declaredEnd = 10 + declaredSize;
  if (declaredEnd > bytes.length) return bytes;

  // The frames that fit inside the declared tag.
  const inside = readId3Frames(bytes, 10, declaredEnd);
  const at = inside.length ? inside[inside.length - 1].end : 10;
  if (at !== declaredEnd) return bytes; // The tag is damaged in some other way; leave it.

  // Frames that continue past the declared end. The header is simply too small.
  const beyond = readId3Frames(bytes, declaredEnd, bytes.length);
  if (beyond.length === 0) return bytes;

  const extendedEnd = beyond[beyond.length - 1].end;
  writeSyncsafe(bytes, 6, extendedEnd - 10);
  return bytes;
}
