/**
 * Zuno Web — companion server.
 *
 * Replaces the Rust/Tauri backend's network layer with a dependency-free Node server that
 * serves the built frontend and proxies YouTube Music.
 *
 * Why a server at all: the browser cannot call the InnerTube API directly. A cross-origin
 * POST to music.youtube.com/youtubei/* fails the CORS preflight (403), so every request has
 * to come from a server that can set Cookie/Origin/Authorization headers.
 *
 * Why it is the one that fetches the audio: signed googlevideo URLs embed an `ip=` parameter
 * that is covered by the signature, and YouTube validates it. A URL minted by a proxy can
 * only be fetched by that same proxy's egress IP. So the server downloads the bytes and
 * serves them back to the browser itself, and the browser never asks googlevideo for
 * anything. That also means the server does not have to share an IP with the browser — it
 * can sit on a host of its own — though it is usually cheaper and simpler to keep it on the
 * machine that plays the music.
 *
 * Zero dependencies on purpose: `node server/index.mjs` and it runs.
 */

import { createServer } from "node:http";
import { AsyncLocalStorage } from "node:async_hooks";
import { createReadStream, existsSync, statSync, mkdirSync, readFileSync, writeFileSync, existsSync as exists, appendFileSync, unlinkSync, rmSync, readdirSync } from "node:fs";
import { readdir, unlink, rename, readFile, writeFile } from "node:fs/promises";
import { join, extname, dirname, resolve, basename } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import net from "node:net";
import { repairId3Tag } from "./id3.mjs";
import { closeBrowserTree, removeDirectoryEventually } from "./browser.mjs";
import { holdResponse, KEEPALIVE_MS } from "./keepalive.mjs";

/**
 * The web bundle, when it is inside this executable rather than beside it.
 *
 * A single-file build carries the whole app with it — the page, the worker, every
 * asset — so there is no `dist/` folder to read from. Node's own single-file
 * applications can carry assets, and this is how they are read.
 *
 * `process.getBuiltinModule` is used rather than an import so that the same file runs
 * as a module and as the CommonJS script a single-file build needs.
 */
const SEA = (() => {
  try {
    const nodeSea = process.getBuiltinModule?.("node:sea");
    return nodeSea?.isSea?.() ? nodeSea : null;
  } catch {
    return null;
  }
})();

/*
 * Where this file is.
 *
 * `import.meta.url` is the answer in a normal run. A single-file build has no file to
 * point at — the whole server and the whole web bundle are inside one executable — so
 * the answer there is the executable's own path. The optional chaining matters: the
 * bundler that makes the single-file build has no `import.meta` to give.
 */
const SELF_PATH = SEA ? process.execPath : (process.argv[1] ?? process.execPath);
const SELF = import.meta?.url ?? pathToFileURL(SELF_PATH).href;
const HERE = dirname(fileURLToPath(SELF));
const ROOT = resolve(HERE, "..");
const DIST = join(ROOT, "dist");

/**
 * Reads a file that is inside this executable.
 *
 * Returns null when there is no such file, which is the same answer the filesystem
 * gives for a path that is not there.
 *
 * Node hands the contents back as an `ArrayBuffer`, which is not something a response
 * can be ended with, so it is wrapped.
 */
function readBundledAsset(name) {
  if (!SEA) return null;
  try {
    const asset = SEA.getAsset(name);
    return Buffer.isBuffer(asset) ? asset : Buffer.from(asset);
  } catch {
    return null;
  }
}

/**
 * The version this server was built with.
 *
 * The bundler that makes the one-file app is told the version and puts it in. A server
 * run from a checkout reads it out of `package.json` instead.
 */
const VERSION = (() => {
  if (typeof __ZUNO_VERSION__ === "string") return __ZUNO_VERSION__;
  try {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
    return typeof pkg.version === "string" ? pkg.version : "unknown";
  } catch {
    return "unknown";
  }
})();

/*
 * Where the server keeps its state.
 *
 * On a laptop this is a folder beside the code. On a host in the cloud it has to be
 * somewhere that survives a restart, so it can be pointed at a mounted volume. A
 * single-file build has no folder of its own to put it in — it may well be sitting in
 * a downloads folder, or somewhere it cannot write to — so it goes in the person's
 * home directory instead.
 */
const DEFAULT_DATA_DIR = SEA ? join(homedir(), ".zuno") : join(ROOT, ".zuno-data");
const DATA_DIR = resolve(process.env.ZUNO_DATA_DIR ?? DEFAULT_DATA_DIR);
const OFFLINE_DIR = join(DATA_DIR, "offline-audio-v1");
const LOG_DIR = join(DATA_DIR, "logs");
const COOKIE_FILE = join(DATA_DIR, "accounts.json");
const PORT = Number(process.env.ZUNO_PORT ?? 8787);
const HOST = process.env.ZUNO_HOST ?? "127.0.0.1";

/**
 * The key a caller has to present.
 *
 * On a laptop the server listens on the loopback address and nothing else can reach
 * it, so no key is needed and none is set. On a public address every request has to
 * carry one, because the server holds a YouTube session, a Discord socket and a
 * Last.fm session, and it will fetch and stream anything it is asked to.
 *
 * The key is in the app's bundle, so it stops drive-by abuse rather than a determined
 * attacker. It is still much better than nothing.
 */
const ACCESS_KEY = process.env.ZUNO_ACCESS_KEY ?? "";

/**
 * The address the server is reached at, when it cannot work it out from the request.
 *
 * Behind a proxy the request's own `Host` header is usually right, but not always — a
 * platform may route through an internal name. Setting this makes the answer certain.
 */
const PUBLIC_URL = (process.env.ZUNO_PUBLIC_URL ?? "").replace(/\/+$/, "");

/**
 * Whether to believe `x-forwarded-proto` and `x-forwarded-host`.
 *
 * A proxy in front of the server adds them; a client could add them too. It is only
 * safe when something in front is guaranteed to strip what a client sent, which is
 * true of the usual managed platforms and not true of a bare server.
 */
const TRUST_PROXY = /^(1|true|yes)$/i.test(process.env.ZUNO_TRUST_PROXY ?? "");

/**
 * Whether to open the app in a browser once the server is up.
 *
 * The downloaded app does: it is a double-click, and the page appearing is the whole
 * point. A server started in a terminal or by a service manager does not — unless it
 * is told to.
 */
const OPEN_BROWSER = process.env.ZUNO_OPEN
  ? /^(1|true|yes)$/i.test(process.env.ZUNO_OPEN)
  : Boolean(SEA);

/**
 * Whether this server has a screen.
 *
 * A server in the cloud does not, and cannot open a browser for someone to sign in in.
 * It is worth knowing, so the sign-in can say what to do instead of failing obscurely.
 */
const HEADLESS =
  /^(1|true|yes)$/i.test(process.env.ZUNO_HEADLESS ?? "") ||
  (process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY);

/** Chrome UA. YouTube serves different responses to obviously-scripted clients. */
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const MIME_BY_EXT = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".webm": "audio/webm",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".mp4": "audio/mp4",
  ".opus": "audio/ogg",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
  ".wav": "audio/wav",
};

// ---------------------------------------------------------------------------
// Cookie jar
// ---------------------------------------------------------------------------

/**
 * The live YouTube session, kept as an ordered `name=value; name=value` header.
 *
 * Google rotates session cookies constantly, so every response's Set-Cookie is folded back
 * in here rather than trusting the value captured at sign-in.
 */
const jar = {
  cookie: null,
  accounts: [],
  activeSlotId: null,
};

function loadAccounts() {
  try {
    if (!existsSync(COOKIE_FILE)) return;
    const raw = JSON.parse(readFileSync(COOKIE_FILE, "utf8"));
    jar.accounts = Array.isArray(raw.accounts) ? raw.accounts : [];
    jar.activeSlotId = raw.activeSlotId ?? null;
    const active = jar.accounts.find((a) => a.slotId === jar.activeSlotId);
    jar.cookie = active?.cookie ?? null;
  } catch {
    jar.accounts = [];
    jar.activeSlotId = null;
    jar.cookie = null;
  }
}

function saveAccounts() {
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(COOKIE_FILE, JSON.stringify({ accounts: jar.accounts, activeSlotId: jar.activeSlotId }, null, 2));
  } catch (error) {
    console.error("[zuno] could not persist accounts:", error.message);
  }
}

function parseCookieHeader(header) {
  if (!header) return [];
  return header
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const idx = part.indexOf("=");
      if (idx < 0) return null;
      return [part.slice(0, idx), part.slice(idx + 1)];
    })
    .filter(Boolean);
}

function serializeCookiePairs(pairs) {
  return pairs.map(([name, value]) => `${name}=${value}`).join("; ");
}

/** Exact `youtube.com` or a parent of it. A suffix match would hand the session to `notyoutube.com`. */
function isYoutubeCookieHost(hostname) {
  return hostname === "youtube.com" || hostname.endsWith(".youtube.com");
}

/**
 * Folds one Set-Cookie into the jar.
 *
 * A tombstone (empty value / EXPIRED / deleted) removes the cookie, a rotated value
 * replaces it in place, and an unchanged value changes nothing — which is what keeps a
 * busy session from writing the account file on every single response.
 */
function applySetCookie(pairs, setCookieValue) {
  const raw = setCookieValue.split(";")[0].trim();
  const idx = raw.indexOf("=");
  if (idx < 0) return { pairs, changed: false };

  const name = raw.slice(0, idx).trim();
  const value = raw.slice(idx + 1).trim();
  const existing = pairs.findIndex(([n]) => n === name);

  if (!value || value === "EXPIRED" || value === "deleted") {
    if (existing < 0) return { pairs, changed: false };
    const next = pairs.slice();
    next.splice(existing, 1);
    return { pairs: next, changed: true };
  }

  if (existing >= 0) {
    if (pairs[existing][1] === value) return { pairs, changed: false };
    const next = pairs.slice();
    next[existing] = [name, value];
    return { pairs: next, changed: true };
  }

  return { pairs: [...pairs, [name, value]], changed: true };
}

/** The noisy SIDCC family is allowed to wait; a rotated credential is not. */
function isSlowPersistCookie(name) {
  return name === "SIDCC" || name === "__Secure-1PSIDCC" || name === "__Secure-3PSIDCC";
}

let slowPersistTimer = null;

function persistActiveCookie(credentialChanged) {
  const slotId = jar.activeSlotId;
  if (!slotId) return;
  const account = jar.accounts.find((a) => a.slotId === slotId);
  if (!account) return;

  const header = jar.cookie ?? "";
  const names = parseCookieHeader(header).map(([n]) => n);
  const onlySlow = names.length > 0 && names.every(isSlowPersistCookie);

  if (!credentialChanged && onlySlow) {
    if (slowPersistTimer) return;
    slowPersistTimer = setTimeout(() => {
      slowPersistTimer = null;
      account.cookie = jar.cookie;
      saveAccounts();
    }, 300_000);
    return;
  }

  account.cookie = jar.cookie;
  saveAccounts();
}

/** Reduces a header to its account fingerprint. Never leaves the server. */
function cookieAccountIdentity(header) {
  const pairs = parseCookieHeader(header);
  for (const name of ["SAPISID", "__Secure-3PAPISID", "__Secure-1PAPISID"]) {
    const found = pairs.find(([n]) => n === name);
    if (found && found[1]) return found[1];
  }
  return null;
}

// ---------------------------------------------------------------------------
// Media server
// ---------------------------------------------------------------------------

/**
 * Bodies the frontend's <audio> elements read from.
 *
 * Same shape as the Rust media server: a small map of published bodies, each addressable
 * by a stable key, served over HTTP with Range support so the element can seek.
 *
 * The cap is higher than the Rust server's three because these bodies are the *transport*
 * in the web build, not a cache: the Web Audio engine reads the bytes through them, and a
 * track the data source downloads itself — Shemen, First Love Music — is published here
 * before the engine ever sees it. Evicting one of those would fail the song with a 404.
 */
const mediaItems = new Map();
let mediaSequence = 0;
const MEDIA_SERVER_MAX_ITEMS = 8;

function storeMediaItem(key, bytes, mimeType) {
  mediaSequence += 1;
  mediaItems.set(key, { bytes, mimeType, sequence: mediaSequence });
  while (mediaItems.size > MEDIA_SERVER_MAX_ITEMS) {
    let coldestKey = null;
    let coldest = Infinity;
    for (const [k, v] of mediaItems) {
      if (v.sequence < coldest) {
        coldest = v.sequence;
        coldestKey = k;
      }
    }
    if (coldestKey === null) break;
    mediaItems.delete(coldestKey);
  }
  return key;
}

/** Parses a Range header. Mirrors the Rust implementation's semantics exactly. */
function parseMediaRange(rangeHeader, totalLen) {
  if (!rangeHeader || !rangeHeader.startsWith("bytes=") || totalLen === 0) return null;
  const spec = rangeHeader.slice(6).split(",")[0].trim();
  const dash = spec.indexOf("-");
  if (dash < 0) return null;

  const startText = spec.slice(0, dash).trim();
  const endText = spec.slice(dash + 1).trim();

  let start;
  let end;
  if (!startText) {
    const suffix = Number(endText);
    if (!Number.isFinite(suffix)) return null;
    start = Math.max(0, totalLen - suffix);
    end = totalLen - 1;
  } else {
    start = Number(startText);
    end = endText ? Number(endText) : totalLen - 1;
    if (!Number.isFinite(start)) return null;
    if (!Number.isFinite(end)) end = totalLen - 1;
    end = Math.min(end, totalLen - 1);
  }

  if (start > end || start >= totalLen) return null;
  return { start, end };
}

// ---------------------------------------------------------------------------
// Google video fetching
// ---------------------------------------------------------------------------

/** The signed URL's declared content length. The signature covers it, so it is trustworthy. */
function signedContentLength(url) {
  try {
    return Number(new URL(url).searchParams.get("clen") ?? "0") || 0;
  } catch {
    return 0;
  }
}

/**
 * Adds a byte range to a signed URL.
 *
 * googlevideo refuses a `Range:` *header* with a bare 403 — the range has to travel as a
 * `range=` query parameter, and the query must not be re-encoded (the signature covers the
 * raw text, so re-encoding `==` breaks it).
 */
function audioUrlWithRange(url, start, end) {
  const hashIndex = url.indexOf("#");
  const base = hashIndex >= 0 ? url.slice(0, hashIndex) : url;
  const fragment = hashIndex >= 0 ? url.slice(hashIndex) : "";
  return `${base}&range=${start}-${end}${fragment}`;
}

/**
 * The headers googlevideo expects.
 *
 * `Accept-Encoding: identity` matters: a compressed response would not match the byte
 * offsets the signature covers.
 */
function googlevideoHeaders(extra = {}) {
  return {
    "user-agent": UA,
    accept: "*/*",
    "accept-encoding": "identity;q=1, *;q=0",
    "accept-language": "en-US,en;q=0.9",
    origin: "https://music.youtube.com",
    referer: "https://music.youtube.com/",
    ...extra,
  };
}

/**
 * How long a download may go without delivering a single byte before it is given up on.
 *
 * This is a stall deadline rather than a total one, and the distinction matters. The
 * label's throughput swings between 70 kB/s and 1.3 MB/s, so a download that is slow is
 * usually a download that is working: giving up on it would throw away a transfer that was
 * about to finish. A connection that stops delivering altogether is a different thing — it
 * is dead, and no amount of waiting will bring it back.
 */
const AUDIO_DOWNLOAD_STALL_MS = 60 * 1000;

/**
 * How long a download may take altogether.
 *
 * A backstop, not the rule: it exists so that a connection which trickles one byte every
 * fifty seconds cannot hold the connection open forever. In practice the stall deadline is
 * what ends a download.
 */
const AUDIO_DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * How many times a download is attempted before the failure is reported.
 *
 * Two, because the slowness is per connection rather than per file: a fresh connection to
 * the same URL is often an order of magnitude quicker than the one that stalled. A second
 * attempt costs nothing but time, and it is the difference between a song and an error.
 */
const AUDIO_DOWNLOAD_ATTEMPTS = 2;

/** The signal every upstream request runs under. */
function downloadSignal() {
  return AbortSignal.timeout(AUDIO_DOWNLOAD_TIMEOUT_MS);
}

/**
 * Whether a failure is worth another attempt.
 *
 * A timeout, a dropped connection and a server-side hiccup are all worth retrying. A 404
 * or a 403 is not: the same request will be refused the same way.
 */
function isTransientDownloadFailure(error) {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  if (/HTTP (4\d\d)/i.test(message)) return false;
  return true;
}

/**
 * Fetches a slice of a signed googlevideo URL.
 *
 * Returns the bytes for the requested range. A 403 here is almost always an IP-binding
 * failure, which is why the server has to live on the same machine as the browser.
 */
async function fetchAudioRange(url, start, end, cookie) {
  const ranged = audioUrlWithRange(url, start, end);
  const response = await fetch(ranged, {
    headers: googlevideoHeaders(cookie ? { cookie } : {}),
    redirect: "follow",
    signal: downloadSignal(),
  });
  if (!response.ok) {
    throw new Error(`the audio host returned HTTP ${response.status}`);
  }
  return Buffer.from(await response.arrayBuffer());
}

/**
 * Downloads a whole signed URL in parallel ranges.
 *
 * One sequential stream gets throttled by googlevideo; six concurrent ranges do not. The
 * chunks are re-sorted by offset before they are concatenated.
 *
 * The label's own downloads cannot be chunked — it answers a range request with the whole
 * file — so those arrive as one stream, read chunk by chunk so the progress can be
 * reported as they land and a connection that stops delivering can be noticed.
 */
async function fetchAudioRanged(url, cookie, onProgress) {
  const total = signedContentLength(url);

  if (!total) {
    const bytes = await fetchWholeStream(url, cookie, onProgress);
    return repairId3Tag(bytes);
  }

  const chunkSize = Math.min(Math.max(Math.floor(total / 6), 512 * 1024), 4 * 1024 * 1024);
  const ranges = [];
  for (let start = 0; start < total; start += chunkSize) {
    ranges.push([start, Math.min(start + chunkSize - 1, total - 1)]);
  }

  let received = 0;
  const parts = await Promise.all(
    ranges.map(async ([start, end]) => {
      const bytes = await fetchAudioRange(url, start, end, cookie);
      received += bytes.length;
      onProgress?.(received, total);
      return { start, bytes };
    }),
  );

  parts.sort((a, b) => a.start - b.start);
  const joined = Buffer.concat(parts.map((p) => p.bytes));
  if (joined.length !== total) {
    throw new Error(`audio download was incomplete: ${joined.length} of ${total} bytes`);
  }
  return repairId3Tag(joined);
}

/**
 * Reads a whole file as one stream, watching for a connection that stops delivering.
 *
 * The watchdog is rearmed every time a chunk lands, so what it measures is the gap between
 * two chunks rather than the length of the download. A slow transfer is therefore allowed
 * to take as long as it needs, and a dead one is noticed within a minute.
 */
async function fetchWholeStream(url, cookie, onProgress) {
  const controller = new AbortController();
  const backstop = setTimeout(() => controller.abort(), AUDIO_DOWNLOAD_TIMEOUT_MS);
  let watchdog = null;
  const arm = () => {
    if (watchdog) clearTimeout(watchdog);
    watchdog = setTimeout(() => {
      controller.abort(new Error(`the download stalled for ${AUDIO_DOWNLOAD_STALL_MS / 1000} seconds`));
    }, AUDIO_DOWNLOAD_STALL_MS);
  };

  try {
    // Armed before the request as well as during it: a connection that never answers at
    // all is just as dead as one that stops answering halfway.
    arm();
    const response = await fetch(url, {
      headers: googlevideoHeaders(cookie ? { cookie } : {}),
      redirect: "follow",
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`the audio host returned HTTP ${response.status}`);

    /*
     * The length the server declares, so the progress has something to be a fraction of.
     * It is only a hint: a chunked response has none, and the total is then the number of
     * bytes that actually arrived.
     */
    const declared = Number(response.headers.get("content-length")) || 0;
    const chunks = [];
    let received = 0;
    for await (const chunk of response.body) {
      chunks.push(Buffer.from(chunk));
      received += chunk.length;
      onProgress?.(received, declared);
      arm();
    }
    onProgress?.(received, received);
    return Buffer.concat(chunks);
  } finally {
    if (watchdog) clearTimeout(watchdog);
    clearTimeout(backstop);
  }
}

/**
 * Downloads a track, with a stall deadline and one retry.
 *
 * The retry is not paranoia: the label's throughput is per connection, so the second
 * attempt to a URL whose first attempt crawled is routinely the quick one.
 */
async function downloadAudio(url, cookie, onProgress) {
  let lastError;
  for (let attempt = 1; attempt <= AUDIO_DOWNLOAD_ATTEMPTS; attempt += 1) {
    try {
      return await fetchAudioRanged(url, cookie, onProgress);
    } catch (error) {
      lastError = error;
      const stalled = error instanceof Error && /stall/i.test(error.message);
      if (attempt < AUDIO_DOWNLOAD_ATTEMPTS && isTransientDownloadFailure(error)) {
        console.warn(
          `[zuno] audio download attempt ${attempt} of ${AUDIO_DOWNLOAD_ATTEMPTS} failed `
          + `(${stalled ? "stalled" : error?.message ?? error}); trying again`,
        );
        await new Promise((r) => setTimeout(r, 1500));
        continue;
      }
      break;
    }
  }
  throw lastError;
}

/**
 * Reports download progress, one event per whole percent.
 *
 * The desktop build does the same: a chunk-rate feed would flood the page, and the only
 * thing anyone shows is a percentage.
 */
function progressReporter(event, trackId) {
  let lastPercent = 0;
  return (received, total) => {
    if (!total) return;
    const percent = Math.min(100, Math.floor((received * 100) / total));
    if (percent <= lastPercent) return;
    lastPercent = percent;
    broadcast(event, { trackId, receivedBytes: received, totalBytes: total, percent });
  };
}

/** Magic-number sniff, so a downloaded file is served with the container it actually is. */
function sniffContainerMime(bytes) {
  if (!bytes || bytes.length < 12) return "audio/mpeg";
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return "audio/webm; codecs=\"opus\"";
  }
  if (bytes.slice(0, 4).toString("latin1") === "OggS") {
    return bytes.slice(8, 32).toString("latin1").includes("OpusHead")
      ? "audio/ogg; codecs=\"opus\""
      : "audio/ogg";
  }
  if (bytes.slice(4, 8).toString("latin1") === "ftyp") return "audio/mp4";
  if (bytes.slice(0, 4).toString("latin1") === "fLaC") return "audio/flac";
  if (bytes.slice(0, 3).toString("latin1") === "ID3") return "audio/mpeg";
  return "audio/mpeg";
}

// ---------------------------------------------------------------------------
// Offline store
// ---------------------------------------------------------------------------

/**
 * Where a track's offline copy lives.
 *
 * A track id is not necessarily a file name. The labels' ids carry a colon —
 * `shemen:452` — and Windows does not allow a colon in a file name at all; and an id
 * that could walk out of the directory must not be able to.
 *
 * So the characters that are illegal or dangerous are escaped and everything else is
 * left alone. A YouTube id comes out unchanged, and a label's id comes out as
 * `shemen%3A452`, which `decodeURIComponent` turns back into the id.
 *
 * The desktop build refuses a label's id outright, so a track from the label cannot be
 * saved for offline there. The web build can, and does.
 */
function offlineEntryPath(trackId) {
  if (!trackId) throw new Error("invalid track id");
  const name = trackId.replace(/[^A-Za-z0-9._~!()*'-]/g, (character) =>
    encodeURIComponent(character).toUpperCase(),
  );
  // A name the file system would refuse anyway, and one long enough to be a problem.
  if (!name || name.length > 200) throw new Error("invalid track id");
  return join(OFFLINE_DIR, `${name}.bin`);
}

/** The track id a file in the offline store belongs to. */
function trackIdFromEntryName(name) {
  try {
    return decodeURIComponent(name);
  } catch {
    // Not an escaped id — a file from an older version, or one of somebody else's.
    // As it is.
    return name;
  }
}

async function listOfflineEntries() {
  try {
    mkdirSync(OFFLINE_DIR, { recursive: true });
  } catch {
    return [];
  }
  const names = await readdir(OFFLINE_DIR);
  const out = [];
  for (const name of names) {
    if (!name.endsWith(".bin")) continue;
    const path = join(OFFLINE_DIR, name);
    try {
      const stat = statSync(path);
      out.push({
        trackId: trackIdFromEntryName(name.slice(0, -4)),
        fileName: name,
        byteLength: stat.size,
        modifiedAt: stat.mtimeMs,
      });
    } catch {
      // Raced with a delete; skip it.
    }
  }
  return out;
}

async function offlineStats() {
  const entries = await listOfflineEntries();
  return {
    entryCount: entries.length,
    usedBytes: entries.reduce((sum, e) => sum + e.byteLength, 0),
  };
}

// ---------------------------------------------------------------------------
// Sign-in (Chrome DevTools Protocol)
// ---------------------------------------------------------------------------

/**
 * Signs in by driving a real Chrome/Edge over the DevTools Protocol.
 *
 * The browser is the only thing that can complete a Google sign-in: it has to run the
 * anti-bot challenge, solve any CAPTCHA, and accept the cookie. A WebView (as the Rust
 * build used) was one way to get a real browser; a locally installed Chrome is another,
 * and it needs no bundled dependencies.
 *
 * The session cookie is then read back out of the browser's cookie store.
 */
const loginSessions = new Map();

function findChromeExecutable() {
  const candidates = [
    process.env.ZUNO_CHROME,
    process.env.CHROME_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

async function cdpJson(port, path) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`);
  return response.json();
}

/**
 * A tiny CDP client over the browser's WebSocket endpoint.
 *
 * Node 22+ ships a global WebSocket, so this needs no dependency either.
 */
class CdpClient {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
    socket.addEventListener("message", (event) => {
      let message;
      try {
        message = JSON.parse(typeof event.data === "string" ? event.data : "");
      } catch {
        return;
      }
      if (message.id && this.pending.has(message.id)) {
        const { resolve, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) reject(new Error(message.error.message ?? "CDP error"));
        else resolve(message.result);
      }
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP ${method} timed out`));
        }
      }, 30_000);
    });
  }

  close() {
    try {
      this.socket.close();
    } catch {
      // Already closed.
    }
  }
}

async function openCdp(port) {
  const target = await cdpJson(port, "/json/new?about:blank").catch(async () => {
    // /json/new needs a PUT on newer Chrome builds.
    const response = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" });
    return response.json();
  });
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", () => reject(new Error("could not attach to the browser")), { once: true });
  });
  return { client: new CdpClient(socket), targetId: target.id };
}

/** Reads the cookies the browser holds for music.youtube.com. */
async function readMusicCookies(client) {
  const result = await client.send("Network.getCookies", { urls: ["https://music.youtube.com/"] });
  const cookies = (result.cookies ?? [])
    .filter((cookie) => cookie.name && cookie.value)
    .map((cookie) => `${cookie.name}=${cookie.value}`);
  return cookies.join("; ");
}

const AUTH_COOKIE_NAMES = ["SAPISID", "__Secure-1PAPISID", "__Secure-3PAPISID"];

function hasAuthCookie(header) {
  const names = parseCookieHeader(header).map(([name]) => name);
  return AUTH_COOKIE_NAMES.some((name) => names.includes(name));
}

/**
 * Removes the sign-in profiles that earlier versions left behind.
 *
 * A profile is a browser's whole user data directory — a hundred megabytes or more — and
 * a sign-in that did not clean up after itself left one behind every time. The ones that
 * are old enough cannot belong to a sign-in that is running now.
 */
function sweepStaleLoginProfiles(maxAgeMs = 60 * 60 * 1000) {
  let names;
  try {
    names = readdirSync(DATA_DIR);
  } catch {
    return;
  }
  const now = Date.now();
  for (const name of names) {
    if (!name.startsWith("login-profile-")) continue;
    const dir = join(DATA_DIR, name);
    try {
      if (now - statSync(dir).mtimeMs < maxAgeMs) continue;
    } catch {
      continue;
    }
    removeDirectoryEventually(dir, 2).catch(() => {});
  }
}

/**
 * Runs the sign-in: launches a browser at the Google entry point and polls for the
 * session cookie until it appears or the user gives up.
 */
async function signInYoutubeMusic({ timeoutMs = 300_000 } = {}) {
  const chrome = findChromeExecutable();
  if (!chrome) {
    throw new Error(
      HEADLESS
        ? "This server has no screen, so it cannot open a browser for you to sign in in. Sign in on a machine that has one and hand the session over with `npm run web:push-session`."
        : "No Chrome or Edge found. Set ZUNO_CHROME to a Chrome/Edge executable, or sign in with a browser profile that already has a YouTube Music session.",
    );
  }

  const port = 9222 + Math.floor(Math.random() * 500);
  const profileDir = join(DATA_DIR, `login-profile-${Date.now()}`);
  mkdirSync(profileDir, { recursive: true });

  const child = spawn(chrome, [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--new-window",
    "https://music.youtube.com/",
  ], { detached: true, stdio: "ignore" });
  child.unref();

  const deadline = Date.now() + timeoutMs;
  try {
    // Give the browser a moment to open its debugging port.
    let version = null;
    while (Date.now() < deadline) {
      try {
        version = await cdpJson(port, "/json/version");
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 500));
      }
    }
    if (!version) throw new Error("the browser did not expose a debugging port");

    while (Date.now() < deadline) {
      const { client } = await openCdp(port);
      try {
        await client.send("Network.enable");
        const header = await readMusicCookies(client);
        if (header && hasAuthCookie(header)) {
          client.close();
          return header;
        }
      } catch {
        // The target may have navigated; retry on the next poll.
      } finally {
        client.close();
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    throw new Error("YouTube Music sign-in timed out.");
  } finally {
    /*
     * Close the browser.
     *
     * The window the user signed in through has served its purpose, and leaving it
     * running would keep a browser and all of its renderers alive for the rest of the
     * session. The profile goes with it: it is disposable, and it is a hundred
     * megabytes of somebody's browsing history.
     */
    await closeBrowserTree(child.pid);
    await removeDirectoryEventually(profileDir);
  }
}

// ---------------------------------------------------------------------------
// Command handlers
// ---------------------------------------------------------------------------

const handlers = {
  // -- HTTP proxy -----------------------------------------------------------

  /**
   * The single HTTP egress path, mirroring the Rust `proxy_http_request`.
   *
   * The browser cannot set Cookie/Origin/Authorization, and InnerTube needs all three.
   */
  async proxy_http_request({ input }) {
    const { url, method = "GET", headers = {}, body_base64, timeout_ms } = input ?? {};
    if (!url) throw new Error("invalid URL");

    const target = new URL(url);
    const outHeaders = { ...headers, "user-agent": headers["user-agent"] ?? UA };

    // Only YouTube hosts get the session. A lookalike domain must never see it.
    if (headers.cookie && isYoutubeCookieHost(target.hostname)) {
      outHeaders.cookie = jar.cookie ?? headers.cookie;
    }
    delete outHeaders["content-length"];
    delete outHeaders.host;

    const controller = new AbortController();
    const timer = timeout_ms ? setTimeout(() => controller.abort(), timeout_ms) : null;

    let response;
    try {
      response = await fetch(url, {
        method,
        headers: outHeaders,
        body: body_base64 ? Buffer.from(body_base64, "base64") : undefined,
        redirect: "follow",
        signal: controller.signal,
      });
    } finally {
      if (timer) clearTimeout(timer);
    }

    const setCookies = typeof response.headers.getSetCookie === "function"
      ? response.headers.getSetCookie()
      : [];

    let cookie;
    if (setCookies.length > 0 && isYoutubeCookieHost(target.hostname)) {
      let pairs = parseCookieHeader(jar.cookie);
      let changed = false;
      let credentialChanged = false;
      for (const raw of setCookies) {
        const before = pairs.length;
        const result = applySetCookie(pairs, raw);
        pairs = result.pairs;
        if (result.changed) {
          changed = true;
          const name = raw.split("=", 1)[0].trim();
          if (!isSlowPersistCookie(name)) credentialChanged = true;
        }
        if (pairs.length !== before) credentialChanged = true;
      }
      if (changed) {
        jar.cookie = serializeCookiePairs(pairs);
        cookie = jar.cookie;
        persistActiveCookie(credentialChanged);
      }
    }

    const body = Buffer.from(await response.arrayBuffer());
    const outHeadersOut = {};
    response.headers.forEach((value, key) => {
      if (key.toLowerCase() === "set-cookie") return;
      outHeadersOut[key] = value;
    });

    return {
      status: response.status,
      headers: outHeadersOut,
      body_base64: body.toString("base64"),
      ...(cookie ? { cookie } : {}),
    };
  },

  // -- Session --------------------------------------------------------------

  async load_youtube_music_cookie() {
    return jar.cookie;
  },

  /**
   * Takes a session cookie that was obtained elsewhere.
   *
   * A server in the cloud cannot open a browser for the person to sign in in — there
   * is no screen. So the session is signed in on a machine that has one, and handed
   * over: `npm run web:push-session` reads the local server's cookie and sends it
   * here.
   */
  async set_youtube_music_cookie({ cookie } = {}) {
    if (typeof cookie !== "string" || !cookie.trim()) throw new Error("no cookie was given");
    const value = cookie.trim();
    const identity = cookieAccountIdentity(value);

    const existing = jar.accounts.find((a) => a.identity === identity);
    if (existing) {
      existing.cookie = value;
      jar.activeSlotId = existing.slotId;
    } else {
      const slotId = createHash("sha256").update(`${identity}:${Date.now()}`).digest("hex").slice(0, 32);
      jar.accounts.push({ slotId, identity, cookie: value, addedAtMs: Date.now() });
      jar.activeSlotId = slotId;
    }
    jar.cookie = value;
    saveAccounts();
    return { cookie: value, accountChanged: Boolean(identity), slotId: jar.activeSlotId };
  },

  async sign_in_youtube_music({ timeoutMs } = {}) {
    // The desktop app waits five minutes for a person to sign in; the browser build
    // asks for the same. A shorter deadline is only for the tests.
    const cookie = await signInYoutubeMusic(
      timeoutMs ? { timeoutMs: Number(timeoutMs) } : {},
    );
    const identity = cookieAccountIdentity(cookie);
    const existing = jar.accounts.find((a) => a.identity === identity);

    if (existing) {
      existing.cookie = cookie;
      jar.activeSlotId = existing.slotId;
    } else {
      const slotId = createHash("sha256").update(`${identity}:${Date.now()}`).digest("hex").slice(0, 32);
      jar.accounts.push({ slotId, identity, cookie, addedAtMs: Date.now() });
      jar.activeSlotId = slotId;
    }
    jar.cookie = cookie;
    saveAccounts();

    return { cookie, accountChanged: Boolean(identity), slotId: jar.activeSlotId };
  },

  async refresh_youtube_music_cookie() {
    if (!jar.cookie) return null;
    try {
      const cookie = await signInYoutubeMusic({ timeoutMs: 30_000 });
      jar.cookie = cookie;
      const account = jar.accounts.find((a) => a.slotId === jar.activeSlotId);
      if (account) account.cookie = cookie;
      saveAccounts();
      return cookie;
    } catch {
      return null;
    }
  },

  async delete_youtube_music_cookie() {
    const account = jar.accounts.find((a) => a.slotId === jar.activeSlotId);
    if (account) {
      jar.accounts = jar.accounts.filter((a) => a.slotId !== jar.activeSlotId);
    }
    const next = jar.accounts[0] ?? null;
    jar.activeSlotId = next?.slotId ?? null;
    jar.cookie = next?.cookie ?? null;
    saveAccounts();
    return jar.cookie;
  },

  async list_youtube_music_accounts() {
    return jar.accounts.map((account) => ({
      slotId: account.slotId,
      name: account.name ?? null,
      avatarUrl: account.avatarUrl ?? null,
      isActive: account.slotId === jar.activeSlotId,
    }));
  },

  async switch_youtube_music_account({ slotId }) {
    const account = jar.accounts.find((a) => a.slotId === slotId);
    if (!account) throw new Error("unknown account");
    jar.activeSlotId = slotId;
    jar.cookie = account.cookie;
    saveAccounts();
    return jar.cookie;
  },

  async remove_youtube_music_account({ slotId }) {
    jar.accounts = jar.accounts.filter((a) => a.slotId !== slotId);
    if (jar.activeSlotId === slotId) {
      const next = jar.accounts[0] ?? null;
      jar.activeSlotId = next?.slotId ?? null;
      jar.cookie = next?.cookie ?? null;
    }
    saveAccounts();
    return jar.cookie;
  },

  async update_youtube_music_account_profile({ slotId, name, avatarUrl }) {
    const account = jar.accounts.find((a) => a.slotId === slotId);
    if (!account) return;
    if (name !== undefined) account.name = name;
    if (avatarUrl !== undefined) account.avatarUrl = avatarUrl;
    saveAccounts();
  },

  // -- Audio ----------------------------------------------------------------

  /**
   * Downloads a track and publishes it for the frontend's <audio> element.
   *
   * The bytes are fetched here — not in the browser — because googlevideo does not send
   * CORS headers and the signed URL is bound to this server's IP.
   */
  async fetch_audio_source({ url, trackId, mimeType, cookie }) {
    const bytes = await downloadAudio(
      url,
      cookie ?? null,
      progressReporter("audio-download-progress", trackId),
    );
    const key = storeMediaItem(`stream-${trackId}`, bytes, mimeType || sniffContainerMime(bytes));
    return {
      url: `${baseUrl()}/__zuno/media/${encodeURIComponent(key)}`,
      mimeType: mimeType || sniffContainerMime(bytes),
      byteLength: bytes.length,
    };
  },

  async media_source_published({ url }) {
    const key = decodeMediaKey(url);
    return key !== null && mediaItems.has(key);
  },

  async media_server_release() {
    const count = mediaItems.size;
    mediaItems.clear();
    return count;
  },

  // -- Offline --------------------------------------------------------------

  async offline_audio_save({ url, trackId, cookie }) {
    mkdirSync(OFFLINE_DIR, { recursive: true });
    const target = offlineEntryPath(trackId);
    const part = `${target}.part`;

    /*
     * The track may already be in hand.
     *
     * The app downloads a track to play it, and the offline copy is the same bytes.
     * Fetching them a second time is minutes of somebody else's bandwidth for nothing —
     * and the label's bandwidth is the scarce thing in this whole arrangement.
     */
    const published = mediaItems.get(`stream-${trackId}`);
    let bytes;
    if (published?.bytes) {
      bytes = published.bytes;
      // The copy is already whole, so the progress goes straight to the end.
      broadcast("offline-download-progress", {
        trackId,
        receivedBytes: bytes.length,
        totalBytes: bytes.length,
        percent: 100,
      });
    } else {
      bytes = await downloadAudio(
        url,
        cookie ?? null,
        progressReporter("offline-download-progress", trackId),
      );
    }

    // Write to a .part and rename, so an interrupted write can never leave a truncated
    // file that looks complete.
    await writeFile(part, bytes);
    await rename(part, target);
    return bytes.length;
  },

  async offline_audio_source({ trackId, mimeType }) {
    const path = offlineEntryPath(trackId);
    const bytes = await readFile(path);
    const key = storeMediaItem(`offline-${trackId}`, bytes, mimeType || sniffContainerMime(bytes));
    return {
      url: `${baseUrl()}/__zuno/media/${encodeURIComponent(key)}`,
      mimeType: mimeType || sniffContainerMime(bytes),
      byteLength: bytes.length,
    };
  },

  async offline_audio_has({ trackId }) {
    try {
      return existsSync(offlineEntryPath(trackId));
    } catch {
      return false;
    }
  },

  async offline_audio_remove({ trackId }) {
    try {
      await unlink(offlineEntryPath(trackId));
    } catch {
      // Already gone.
    }
  },

  async offline_audio_list() {
    const entries = await listOfflineEntries();
    return entries.map((entry) => ({ trackId: entry.trackId, byteLength: entry.byteLength }));
  },

  async offline_audio_stats() {
    return offlineStats();
  },

  /** Deletes least-recently-modified entries until the store is under the ceiling. */
  async offline_audio_prune({ maxBytes }) {
    const entries = await listOfflineEntries();
    entries.sort((a, b) => a.modifiedAt - b.modifiedAt);
    let used = entries.reduce((sum, e) => sum + e.byteLength, 0);
    for (const entry of entries) {
      if (used <= maxBytes) break;
      try {
        // The file's own name, not one worked out from the track id: a file from an
        // older version, or one whose name is not an escaped id, still has to go.
        await unlink(join(OFFLINE_DIR, entry.fileName));
        used -= entry.byteLength;
      } catch {
        // Already gone.
      }
    }
    return offlineStats();
  },

  // -- Misc -----------------------------------------------------------------

  async fetch_youtube_music_audio({ videoId }) {
    // The Android client returns undeciphered URLs and needs no PO token, which makes it
    // the reliable fallback for a server-side resolve.
    const context = {
      clientName: "ANDROID",
      clientVersion: "20.10.38",
      androidSdkVersion: 34,
      osName: "Android",
      osVersion: "14",
      hl: "en",
      gl: "US",
    };
    const response = await fetch("https://music.youtube.com/youtubei/v1/player?prettyPrint=false", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "user-agent": "com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip",
        origin: "https://music.youtube.com",
        "x-youtube-client-name": "3",
        "x-youtube-client-version": context.clientVersion,
      },
      body: JSON.stringify({ context: { client: context }, videoId, contentCheckOk: true, racyCheckOk: true }),
    });
    const json = await response.json();
    const formats = (json?.streamingData?.adaptiveFormats ?? []).filter((f) => f.url);
    if (!formats.length) throw new Error("no playable audio format was returned");
    const format = formats.find((f) => (f.mimeType ?? "").includes("opus")) ?? formats[0];
    const bytes = await downloadAudio(format.url, null);
    return { bodyBase64: bytes.toString("base64"), mimeType: format.mimeType ?? sniffContainerMime(bytes) };
  },

  async frontend_log({ level, context, payload }) {
    writeLog(level, context, payload);
  },

  async desktop_environment() {
    return "";
  },

  /**
   * What this server is.
   *
   * The app asks, because the answer decides what it can do about updates: a page
   * hosted somewhere is replaced by a new deployment and the service worker picks it
   * up, while the one-file app is a file somebody downloaded, and a new version is a
   * new file to download.
   */
  async app_runtime_info() {
    return {
      version: VERSION,
      singleFile: Boolean(SEA),
      platform: process.platform,
      arch: process.arch,
      dataDir: DATA_DIR,
    };
  },

  async quit_app() {
    process.exit(0);
  },

  async app_memory_report() {
    return { totalWorkingSetMb: 0, totalCommitMb: 0, processes: [] };
  },

  async open_current_log() {
    // The web build's log lives beside the offline store.
    openLogFile();
  },

  // -- Last.fm -------------------------------------------------------------

  async lastfm_auth_token() {
    const token = await lastfmCall({ method: "auth.getToken" });
    return {
      authUrl: `https://www.last.fm/api/auth/?api_key=${LASTFM_API_KEY}&token=${token.token}`,
      token: token.token,
    };
  },

  async lastfm_complete_auth({ token }) {
    const response = await lastfmCall({ method: "auth.getSession", token: String(token ?? "") });
    lastfmSession = { username: response.session.name, sessionKey: response.session.key };
    saveLastfmSession();
    return { username: response.session.name };
  },

  async lastfm_get_session() {
    return lastfmSession ? { username: lastfmSession.username } : null;
  },

  async lastfm_disconnect() {
    lastfmSession = null;
    saveLastfmSession();
  },

  async lastfm_update_now_playing({ input }) {
    if (!lastfmSession) throw new Error("Last.fm is not connected.");
    const params = { method: "track.updateNowPlaying", sk: lastfmSession.sessionKey };
    params.artist = cleanMetadata(input.artist, "artist");
    params.track = cleanMetadata(input.track, "track");
    if (input.album) params.album = cleanMetadata(input.album, "album");
    if (input.duration > 0) params.duration = String(input.duration);
    await lastfmCall(params);
  },

  async lastfm_scrobble({ input }) {
    if (!lastfmSession) throw new Error("Last.fm is not connected.");
    const params = { method: "track.scrobble", sk: lastfmSession.sessionKey };
    params["artist[0]"] = cleanMetadata(input.artist, "artist");
    params["track[0]"] = cleanMetadata(input.track, "track");
    params["timestamp[0]"] = String(input.timestamp);
    if (input.album) params["album[0]"] = cleanMetadata(input.album, "album");
    if (input.duration > 0) params["duration[0]"] = String(input.duration);
    await lastfmCall(params);
  },

  // -- Discord Rich Presence -----------------------------------------------

  async discord_rpc_update({ title, artist, album, artworkUrl, songUrl, artistUrl, albumUrl, duration, currentTime, isPlaying }) {
    await discordRpc.update({
      title, artist, album, artworkUrl, songUrl, artistUrl, albumUrl, duration, currentTime, isPlaying,
    });
  },

  async discord_rpc_clear() {
    await discordRpc.clear();
  },
};

/**
 * Appends a line to the log file.
 *
 * The desktop build wrote to `<app_log_dir>/current.log` and truncated it on launch.
 * The web build keeps the same shape: one file beside the offline store, wiped when the
 * server starts.
 */
function writeLog(level, context, payload) {
  try {
    mkdirSync(LOG_DIR, { recursive: true });
    const line = JSON.stringify({
      timestamp: new Date().toISOString(),
      level,
      context,
      payload: typeof payload === "string" ? payload : JSON.parse(payload ?? "null"),
    });
    appendFileSync(join(LOG_DIR, "current.log"), `${line}\n`);
  } catch {
    // A failed log write must never break the app.
  }
}

function openLogFile() {
  try {
    mkdirSync(LOG_DIR, { recursive: true });
    const path = join(LOG_DIR, "current.log");
    if (!existsSync(path)) writeFileSync(path, "");
    const opener = process.platform === "win32" ? "cmd" : "xdg-open";
    const args = process.platform === "win32" ? ["/c", "start", "", path] : [path];
    spawn(opener, args, { detached: true, stdio: "ignore" }).unref();
  } catch {
    // Opening the log is a convenience, not a requirement.
  }
}

// ---------------------------------------------------------------------------
// Last.fm
// ---------------------------------------------------------------------------

const LASTFM_API_URL = "https://ws.audioscrobbler.com/2.0/";
const LASTFM_API_KEY = "802624099e59adcc599c9f6e6aa60371";
const LASTFM_SHARED_SECRET = "186e5d4fa717d145ece7e50aff07757c";
const LASTFM_FILE = join(DATA_DIR, "lastfm.json");

let lastfmSession = null;

function loadLastfmSession() {
  try {
    if (!existsSync(LASTFM_FILE)) return;
    lastfmSession = JSON.parse(readFileSync(LASTFM_FILE, "utf8"));
  } catch {
    lastfmSession = null;
  }
}

function saveLastfmSession() {
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    if (lastfmSession) writeFileSync(LASTFM_FILE, JSON.stringify(lastfmSession));
    else if (existsSync(LASTFM_FILE)) unlinkSync(LASTFM_FILE);
  } catch {
    // The session is a convenience; losing it just means reconnecting.
  }
}

function cleanMetadata(value, label) {
  const normalized = String(value ?? "").split(/\s+/).filter(Boolean).join(" ");
  if (!normalized) throw new Error(`Last.fm ${label} is required.`);
  return normalized;
}

/**
 * A signed Last.fm call.
 *
 * The signature is an MD5 over every parameter in sorted order plus the shared secret,
 * which is what Last.fm's auth scheme expects.
 */
async function lastfmCall(params) {
  const all = { ...params, api_key: LASTFM_API_KEY };
  const payload = Object.keys(all).sort()
    .map((key) => `${key}${all[key]}`)
    .join("");
  all.api_sig = createHash("md5").update(payload + LASTFM_SHARED_SECRET).digest("hex");
  all.format = "json";

  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(all)) body.append(key, String(value));

  const response = await fetch(LASTFM_API_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  const text = await response.text();
  const json = text ? JSON.parse(text) : {};

  if (!response.ok || json.error) {
    throw new Error(json.message ?? `Last.fm returned HTTP ${response.status}.`);
  }
  return json;
}

// ---------------------------------------------------------------------------
// Discord Rich Presence
// ---------------------------------------------------------------------------

/**
 * The Discord IPC client.
 *
 * Discord listens on a local socket — a named pipe on Windows, a unix socket elsewhere
 * — and speaks a length-prefixed JSON protocol. Connecting is optional: if Discord is
 * not running, the presence is simply skipped, which is what the desktop build did too.
 */
const discordRpc = {
  socket: null,
  nextId: 1,
  pending: new Map(),
  ready: false,

  /** The socket paths Discord uses, in the order they are tried. */
  candidates() {
    if (process.platform === "win32") {
      const roots = [
        process.env.APPDATA,
        join(process.env.LOCALAPPDATA ?? "", "..", "Roaming"),
      ].filter(Boolean);
      return roots.flatMap((root) => [0, 1, 2, 3, 4, 5].map((n) => `\\\\.\\pipe\\discord-ipc-${n}`));
    }
    const runtime = process.env.XDG_RUNTIME_DIR ?? "";
    const home = process.env.HOME ?? "";
    return [
      ...(runtime ? [0, 1, 2, 3, 4, 5].map((n) => join(runtime, `discord-ipc-${n}`)) : []),
      ...(home ? [0, 1, 2, 3, 4, 5].map((n) => join(home, `.discord/discord-ipc-${n}`)) : []),
    ];
  },

  async connect() {
    if (this.socket && !this.socket.destroyed) return true;

    for (const path of this.candidates()) {
      const socket = await new Promise((resolve) => {
        try {
          const candidate = net.connect(path);
          candidate.once("connect", () => resolve(candidate));
          candidate.once("error", () => {
            candidate.destroy();
            resolve(null);
          });
        } catch {
          resolve(null);
        }
      });
      if (!socket) continue;

      this.socket = socket;
      this.pending.clear();

      socket.on("data", (chunk) => this.onData(chunk));
      socket.on("close", () => {
        this.socket = null;
        this.ready = false;
      });
      socket.on("error", () => {
        this.socket = null;
        this.ready = false;
      });

      try {
        // The handshake: an op 0 frame carrying the client id.
        await this.send(0, { v: 1, client_id: DISCORD_CLIENT_ID });
        this.ready = true;
        return true;
      } catch {
        this.socket = null;
      }
    }
    return false;
  },

  onData(chunk) {
    // Frames are [op:u32][length:u32][payload].
    let offset = 0;
    while (offset + 8 <= chunk.length) {
      const op = chunk.readUInt32LE(offset);
      const length = chunk.readUInt32LE(offset + 4);
      const body = chunk.subarray(offset + 8, offset + 8 + length);
      offset += 8 + length;
      if (op !== 1) continue;
      try {
        const message = JSON.parse(body.toString("utf8"));
        const pending = this.pending.get(message.evt?.replace("DISPATCH", "READY") ?? "");
        if (pending) {
          this.pending.delete(message.evt);
          pending.resolve(message);
        }
      } catch {
        // A frame we cannot parse is not worth crashing over.
      }
    }
  },

  send(op, payload) {
    return new Promise((resolve, reject) => {
      if (!this.socket || this.socket.destroyed) {
        reject(new Error("Discord is not running."));
        return;
      }
      const body = Buffer.from(JSON.stringify(payload), "utf8");
      const frame = Buffer.alloc(8 + body.length);
      frame.writeUInt32LE(op, 0);
      frame.writeUInt32LE(body.length, 4);
      body.copy(frame, 8);
      this.socket.write(frame);
      resolve();
    });
  },

  async update(activity) {
    if (!await this.connect()) return;

    const payload = {
      cmd: "SET_ACTIVITY",
      args: {
        pid: process.pid,
        activity: {
          details: activity.title ?? "",
          state: activity.isPlaying ? (activity.artist ?? "") : `${activity.artist ?? ""} (paused)`,
          timestamps: activity.isPlaying
            ? { start: Math.floor(Date.now() / 1000) - Math.floor(activity.currentTime ?? 0), end: Math.floor(Date.now() / 1000) + Math.max(0, Math.floor(activity.duration ?? 0) - Math.floor(activity.currentTime ?? 0)) }
            : undefined,
          type: 2,
          assets: activity.artworkUrl ? { large_image: activity.artworkUrl } : undefined,
          buttons: undefined,
        },
      },
      nonce: String(this.nextId++),
    };

    try {
      await this.send(1, payload);
    } catch {
      // Discord went away; the next update reconnects.
      this.socket = null;
      this.ready = false;
    }
  },

  async clear() {
    if (!this.socket || this.socket.destroyed) return;
    try {
      await this.send(1, {
        cmd: "SET_ACTIVITY",
        args: { pid: process.pid, activity: null },
        nonce: String(this.nextId++),
      });
    } catch {
      // Nothing to clear if Discord is gone.
    }
  },
};

const DISCORD_CLIENT_ID = "1515682467154100344";

// ---------------------------------------------------------------------------
// Event broadcast (server -> browser)
// ---------------------------------------------------------------------------

/** Connected browsers, for the progress events the frontend subscribes to. */
const sseClients = new Set();

function broadcast(event, payload) {
  const message = `event: ${event}\ndata: ${JSON.stringify(payload ?? {})}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(message);
    } catch {
      sseClients.delete(client);
    }
  }
}

/**
 * Keeps the event stream alive.
 *
 * A browser gives up on a response that has said nothing for five minutes, and an event
 * stream says nothing whenever nothing is happening — which, for an app that is open
 * and idle, is most of the time. A comment line is ignored by the event stream's parser
 * and counts as a byte all the same, so the connection survives an idle afternoon
 * instead of being torn down and rebuilt every five minutes.
 */
setInterval(() => {
  for (const client of sseClients) {
    try {
      client.write(": ping\n\n");
    } catch {
      sseClients.delete(client);
    }
  }
}, KEEPALIVE_MS).unref();

// ---------------------------------------------------------------------------
// HTTP server
// ---------------------------------------------------------------------------

/**
 * The address the server is reached at, for the request being handled.
 *
 * The media endpoints hand the browser a URL it has to be able to fetch, and that URL
 * has to be the one the browser is already talking to — not the address the server
 * bound to. On a laptop those are the same. Behind a cloud host's proxy they are not:
 * the server binds `0.0.0.0:8787` and is reached at `https://the-app.example.com`.
 *
 * The request's own context is carried through the async call with
 * `AsyncLocalStorage`, because a command may await for minutes and another request may
 * arrive in the meantime; a plain variable would be the wrong answer half the time.
 */
const requestContext = new AsyncLocalStorage();

/** The base URL for the request in hand. */
function baseUrl() {
  const fromRequest = requestContext.getStore()?.base;
  if (fromRequest) return fromRequest;
  if (PUBLIC_URL) return PUBLIC_URL;
  return `http://${HOST}:${PORT}`;
}

/** The base URL the browser used to reach this request. */
function baseForRequest(request) {
  if (PUBLIC_URL) return PUBLIC_URL;

  const headers = request.headers;
  let host = headers.host ?? "";
  let protocol = "http";

  if (TRUST_PROXY) {
    const forwardedHost = String(headers["x-forwarded-host"] ?? "").split(",")[0].trim();
    if (forwardedHost) host = forwardedHost;
    const forwardedProto = String(headers["x-forwarded-proto"] ?? "").split(",")[0].trim();
    if (forwardedProto) protocol = forwardedProto;
  }

  if (!host) host = `${HOST}:${PORT}`;
  return `${protocol}://${host}`;
}

/**
 * Whether the caller may use the server.
 *
 * With no key set the server trusts everybody, which is right when it is only
 * reachable from the loopback address and wrong the moment it is on the internet.
 */
function accessAllowed(request, url) {
  if (!ACCESS_KEY) return true;

  const header = request.headers["x-zuno-key"];
  if (typeof header === "string" && header.length > 0) {
    // A timing-safe compare, so a wrong key cannot be guessed a byte at a time.
    if (header.length === ACCESS_KEY.length) {
      let difference = 0;
      for (let index = 0; index < header.length; index += 1) {
        difference |= header.charCodeAt(index) ^ ACCESS_KEY.charCodeAt(index);
      }
      if (difference === 0) return true;
    }
    return false;
  }

  /*
   * The event stream is an `EventSource`, which cannot send a header of its own, so
   * the key may be given in the query string there. It is the one endpoint where that
   * is allowed.
   */
  if (url.pathname === "/__zuno/events") {
    return url.searchParams.get("key") === ACCESS_KEY;
  }
  return false;
}

function readBody(request) {
  /*
   * A cap, because the server is reachable from the internet.
   *
   * The arguments are small — a URL, a track id, a header map — so a megabyte is
   * generous. Without a cap, one request could ask the server to hold as much memory
   * as it likes.
   */
  const limit = 1024 * 1024;
  return new Promise((resolvePromise, reject) => {
    const chunks = [];
    let size = 0;
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error("the request body is too large"));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolvePromise(Buffer.concat(chunks)));
    request.on("error", reject);
  });
}

function decodeMediaKey(url) {
  if (typeof url !== "string") return null;
  const marker = "/__zuno/media/";
  const index = url.indexOf(marker);
  if (index < 0) return null;
  return decodeURIComponent(url.slice(index + marker.length));
}

/**
 * Serves a file from the web bundle.
 *
 * The bundle is either a folder on disk or, in a single-file build, a set of files
 * inside the executable. Both are answered the same way.
 */
function serveStatic(request, response, pathname) {
  let relative = pathname === "/" ? "/index.html" : pathname;
  if (relative.endsWith("/")) relative += "index.html";
  const path = join(DIST, relative);

  // Refuse anything that escapes dist/.
  if (!path.startsWith(DIST)) {
    response.writeHead(403).end("forbidden");
    return;
  }

  if (SEA) {
    serveBundledAsset(response, relative);
    return;
  }

  if (!existsSync(path) || statSync(path).isDirectory()) {
    // SPA fallback: unknown paths are client-side routes.
    const fallback = join(DIST, "index.html");
    if (!existsSync(fallback)) {
      response.writeHead(404).end("not found");
      return;
    }
    response.writeHead(200, { "content-type": MIME_BY_EXT[".html"] });
    createReadStream(fallback).pipe(response);
    return;
  }

  const ext = extname(path).toLowerCase();
  response.writeHead(200, {
    "content-type": MIME_BY_EXT[ext] ?? "application/octet-stream",
    "cache-control": staticCacheControl(relative),
  });
  createReadStream(path).pipe(response);
}

/**
 * Serves a file that is inside the executable.
 *
 * The bundle in a single-file build is a handful of files — the page, the worker, the
 * manifest, the icons and the hashed assets — so they are read into memory. The
 * largest is well under a megabyte.
 */
function serveBundledAsset(response, relative) {
  const asset = readBundledAsset(`dist${relative}`);
  if (asset) {
    const ext = extname(relative).toLowerCase();
    response.writeHead(200, {
      "content-type": MIME_BY_EXT[ext] ?? "application/octet-stream",
      "cache-control": staticCacheControl(relative),
    });
    response.end(asset);
    return;
  }

  // SPA fallback: unknown paths are client-side routes.
  const fallback = readBundledAsset("dist/index.html");
  if (!fallback) {
    response.writeHead(404).end("not found");
    return;
  }
  response.writeHead(200, { "content-type": MIME_BY_EXT[".html"] });
  response.end(fallback);
}

/**
 * How long a static file may be cached.
 *
 * The assets carry hashed names, so they can be kept forever. Two files cannot: the page
 * itself, which names the assets, and the service worker, which the browser must be able
 * to replace with a newer one.
 */
function staticCacheControl(relative) {
  if (relative === "/index.html" || relative === "/sw.js" || relative === "/manifest.webmanifest") {
    return "no-cache";
  }
  return "public, max-age=31536000, immutable";
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", `http://${request.headers.host ?? `${HOST}:${PORT}`}`);
  const pathname = url.pathname;

  /*
   * A client that goes away mid-response is not a failure, and it is not a throw either:
   * it is an event on the response stream. Nothing else is listening for it, and an
   * event nobody listens for takes the server down.
   */
  response.on("error", () => {});

  /*
   * Cross-origin access.
   *
   * The companion server is a local helper, and the frontend may be served from anywhere:
   * the same origin in the default setup, a Vite dev server on another port in
   * development, or a free static host such as Cloudflare Pages when the app is
   * installed as a PWA and the server stays on the machine it runs on.
   *
   * `access-control-allow-private-network` is what makes that last case work: Chrome
   * treats a request from a public https origin to a loopback address as a private
   * network request and asks for permission with a preflight first.
   *
   * `range` is in the allowed headers because the `<audio>` element asks for byte ranges,
   * and `Range` is not one of the headers a browser may send without asking.
   */
  response.setHeader("access-control-allow-origin", request.headers.origin ?? "*");
  // `x-zuno-key` is the header a server on the internet asks for, and the browser
  // checks this list before it sends it.
  response.setHeader(
    "access-control-allow-headers",
    "content-type, authorization, range, accept, x-zuno-key",
  );
  response.setHeader("access-control-allow-methods", "GET, POST, PUT, OPTIONS, DELETE");
  response.setHeader(
    "access-control-expose-headers",
    "content-range, content-length, accept-ranges, content-type",
  );
  response.setHeader("access-control-allow-private-network", "true");
  response.setHeader("vary", "origin");
  if (request.method === "OPTIONS") {
    response.writeHead(204).end();
    return;
  }

  /*
   * The key.
   *
   * The static bundle is served to anybody who asks — it is a web page, and a key in
   * its URL would only be in the way. Everything under `/__zuno/` is the server
   * itself, and that is what the key guards.
   *
   * The health check is the one exception: a platform's uptime check has nowhere to
   * put a key, and a server that cannot be probed cannot be restarted by its host.
   * It says less when the caller has no key, which is handled where it is answered.
   */
  if (
    pathname.startsWith("/__zuno/") &&
    pathname !== "/__zuno/health" &&
    !accessAllowed(request, url)
  ) {
    response.writeHead(401, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: "this server needs an access key" }));
    return;
  }

  try {
    if (pathname === "/__zuno/ipc" && request.method === "POST") {
      const raw = await readBody(request);
      const { cmd, args } = JSON.parse(raw.toString("utf8") || "{}");
      const handler = handlers[cmd];
      if (!handler) {
        response.writeHead(404, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: `unknown command: ${cmd}` }));
        return;
      }

      /*
       * The command may take minutes, so the response is held open and kept alive while
       * it runs. See `keepalive.mjs`.
       */
      const held = holdResponse(response);
      // The response, not the request: a request's "close" means its body has been
      // read, which has already happened by now.
      response.on("close", () => held.abandon());

      try {
        // The command runs with this request's context, so a URL it hands back is the
        // address the browser is already using.
        const result = await requestContext.run({ base: baseForRequest(request) }, () =>
          handler(args ?? {}),
        );
        held.finish(200, { result: result ?? null });
      } catch (error) {
        held.finish(500, { error: error?.message ?? String(error) });
      }
      return;
    }

    if (pathname === "/__zuno/events") {
      response.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      response.write(": connected\n\n");
      sseClients.add(response);
      // A browser that closes the tab takes the socket with it, and the write that finds
      // out is an event on the response rather than a throw. Nothing is listening for it,
      // and an event nobody listens for takes the server down.
      response.on("error", () => sseClients.delete(response));
      response.on("close", () => sseClients.delete(response));
      request.on("close", () => sseClients.delete(response));
      return;
    }

    if (pathname.startsWith("/__zuno/media/")) {
      const key = decodeURIComponent(pathname.slice("/__zuno/media/".length));
      const item = mediaItems.get(key);
      if (!item) {
        response.writeHead(404).end("not found");
        return;
      }
      const total = item.bytes.length;
      const range = parseMediaRange(request.headers.range, total);

      const headers = {
        "content-type": item.mimeType,
        "accept-ranges": "bytes",
        // no-store on purpose: without it the browser keeps its own second copy of every
        // track in the renderer.
        "cache-control": "no-store",
        "access-control-allow-origin": request.headers.origin ?? "*",
        "access-control-expose-headers": "content-range, content-length, accept-ranges",
        "access-control-allow-private-network": "true",
      };

      if (!range) {
        response.writeHead(200, { ...headers, "content-length": total });
        response.end(item.bytes);
        return;
      }

      const slice = item.bytes.subarray(range.start, range.end + 1);
      response.writeHead(206, {
        ...headers,
        "content-length": slice.length,
        "content-range": `bytes ${range.start}-${range.end}/${total}`,
      });
      response.end(slice);
      return;
    }

    if (pathname === "/__zuno/health") {
      response.writeHead(200, { "content-type": "application/json" });
      /*
       * The health check has to answer without a key — a platform's uptime check has
       * nowhere to put one — so it says as little as possible when the key is missing.
       */
      const detailed = !ACCESS_KEY || accessAllowed(request, url);
      response.end(JSON.stringify(
        detailed
          ? {
              ok: true,
              // An actual Google sign-in, not merely "the jar holds some cookie" —
              // anonymous InnerTube responses set PREF and VISITOR_INFO cookies, so a
              // non-empty jar does not mean the user is signed in.
              signedIn: hasAuthCookie(jar.cookie ?? ""),
              hasCookie: Boolean(jar.cookie),
              mediaItems: mediaItems.size,
              offline: await offlineStats(),
            }
          : { ok: true },
      ));
      return;
    }

    serveStatic(request, response, pathname);
  } catch (error) {
    /*
     * One failed request must not take the server down.
     *
     * The answer may already have been started — the page's headers, say — and writing
     * a second set of them is itself an error, which is how a server ends up dying on
     * a request it could have shrugged off.
     */
    console.error(`[zuno] ${request.method} ${pathname} failed:`, error);
    if (response.headersSent) {
      response.end();
    } else {
      response.writeHead(500).end(`server error: ${error?.message ?? error}`);
    }
  }
});

loadAccounts();
loadLastfmSession();
mkdirSync(OFFLINE_DIR, { recursive: true });
mkdirSync(LOG_DIR, { recursive: true });
// The log is truncated on launch, the way the desktop build's was.
try {
  writeFileSync(join(LOG_DIR, "current.log"), "");
} catch {
  // A missing log file is not worth failing over.
}
sweepStaleLoginProfiles();

/**
 * Opens a web page in the person's browser.
 *
 * Used by the downloaded app: it starts the server and puts the page in front of
 * whoever double-clicked it, so there is nothing else to do.
 */
function openInBrowser(url) {
  try {
    if (process.platform === "win32") {
      // `start` is a command built into the shell, not a program of its own.
      spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore" }).unref();
    } else if (process.platform === "darwin") {
      spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
    } else {
      spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
    }
  } catch {
    // Opening the browser is a convenience, not a requirement.
  }
}

server.listen(PORT, HOST, () => {
  console.log(`[zuno] companion server on http://${HOST}:${PORT}`);
  console.log(`[zuno] serving ${SEA ? "the app inside this file" : DIST}`);
  console.log(`[zuno] signed in: ${jar.cookie ? "yes" : "no"}`);
  console.log(`[zuno] data: ${DATA_DIR}`);
  console.log(`[zuno] access key: ${ACCESS_KEY ? "required" : "not required"}`);
  if (PUBLIC_URL) console.log(`[zuno] public address: ${PUBLIC_URL}`);

  /*
   * The downloaded app opens its own page.
   *
   * The address has to be one the browser will accept: `0.0.0.0` is not an address
   * anybody types, so the loopback address is used instead.
   */
  if (OPEN_BROWSER) {
    const address = `http://127.0.0.1:${PORT}`;
    console.log(`[zuno] opening ${address}`);
    openInBrowser(address);
  }
});

/**
 * Shutting down without losing anything.
 *
 * A cloud host sends SIGTERM before it stops an instance, and a deploy is a restart.
 * The accounts are written as they change, but the state is saved once more on the way
 * out, the event streams are closed so the clients do not wait for a timeout, and the
 * process leaves on its own terms rather than being killed halfway through something.
 */
let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[zuno] ${signal} — stopping`);

  try {
    saveAccounts();
  } catch {
    // A failed save must not stop the shutdown.
  }

  for (const client of sseClients) {
    try {
      client.end();
    } catch {
      // Already gone.
    }
  }
  sseClients.clear();

  server.close(() => process.exit(0));
  // A client that will not let go would keep the process alive forever.
  setTimeout(() => process.exit(0), 5_000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

/**
 * The port was not free.
 *
 * This is what a second copy of the downloaded app looks like: the first one is still
 * running. Saying so plainly is better than a stack trace.
 */
server.on("error", (error) => {
  if (error?.code === "EADDRINUSE") {
    console.error(
      `[zuno] something is already using port ${PORT}. `
        + "Close it and try again, or set ZUNO_PORT to another port.",
    );
    process.exit(1);
  }
  console.error(`[zuno] the server could not start:`, error);
  process.exit(1);
});
