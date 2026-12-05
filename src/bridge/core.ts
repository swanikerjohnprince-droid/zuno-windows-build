/**
 * Browser stand-in for `@tauri-apps/api/core`.
 *
 * This is the whole port in one file. The desktop build reaches Rust through Tauri
 * `invoke`; the web build reaches the companion server (or the browser's own storage
 * APIs) through the same call shape. Every frontend module that imports `invoke` keeps
 * working unchanged, because the command names and argument shapes are identical.
 *
 * The split is:
 *
 *  - **Server-backed** — anything that has to reach YouTube. The browser cannot call
 *    InnerTube directly (the CORS preflight fails), so these go through the companion
 *    server, which can set Cookie/Origin/Authorization headers.
 *
 *  - **Browser-native** — anything the browser can do better than a native process:
 *    the data cache becomes IndexedDB, the offline store becomes IndexedDB, and the
 *    settings file becomes localStorage.
 */

import { cacheClear, cacheGet, cacheSet, cacheSetMaxBytes, cacheStats } from "./webCache";
import { ensureServerEventStream } from "./event";
import { LOCAL_SERVER_BASE, rememberServerBase, serverBase, serverKey } from "./serverOrigin";
import type { FileSystemDirectoryHandle, FileSystemFileHandle, FileSystemHandle } from "./fileSystemAccess";
import type { RustAudioSource } from "../datasource/types";
import {
  nativeAudioDropActive,
  nativeAudioDropStandby,
  nativeAudioHasStandby,
  nativeAudioListOutputDevices,
  nativeAudioLoad,
  nativeAudioPause,
  nativeAudioPauseStandby,
  nativeAudioPlay,
  nativeAudioPlayStandby,
  nativeAudioSeek,
  nativeAudioSeekStandby,
  nativeAudioSetDeckKeyShift,
  nativeAudioSetDeckKeylock,
  nativeAudioSetDeckTempos,
  nativeAudioSetDeckVolumes,
  nativeAudioSetEqualizer,
  nativeAudioSetOutputDevice,
  nativeAudioSetRate,
  nativeAudioSetVolume,
  nativeAudioStop,
  nativeAudioTransition,
  nativeAudioWaveform,
  whenDecodesIdle,
} from "./webAudio";

export type InvokeArgs = Record<string, unknown>;

/**
 * The companion server's origin.
 *
 * Same-origin by default: the server serves the built frontend in production, and the
 * Vite dev server proxies `/__zuno` to it in development. When the frontend is hosted
 * separately the page finds the server on the loopback address and remembers it — see
 * `serverOrigin.ts`.
 */

/** Thrown when the companion server could not be reached at all. */
class ServerUnreachable extends Error {}

/**
 * How long the server is left alone after it could not be reached.
 *
 * Every command the app runs goes through here, and the app logs a great deal — every
 * log line is a command. With the server down, each of those would try this origin and
 * then the loopback address, so a page that is merely offline would drown in requests
 * it knows will fail. The backoff turns that into one attempt every couple of seconds.
 */
const UNREACHABLE_BACKOFF_MS = 2_000;

/** When the server was last found to be unreachable. */
let unreachableSince = 0;
/** The message the last failure produced, so every caller is told the same thing. */
let unreachableMessage = "";

/** Calls one command on one server. */
async function callServer<T>(base: string, cmd: string, args: InvokeArgs): Promise<T> {
  // Read once per request: a `localStorage` read is synchronous, and the settings pane can
  // change the key while a request is in flight.
  const key = serverKey();
  let response: Response;
  try {
    response = await fetch(`${base}/__zuno/ipc`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        // A server on the internet asks for a key. A server on this machine does not,
        // and ignores the header if it is sent.
        ...(key ? { "x-zuno-key": key } : {}),
      },
      body: JSON.stringify({ cmd, args }),
    });
  } catch (error) {
    throw new ServerUnreachable(
      `${base || "the companion server"} could not be reached (${error instanceof Error ? error.message : String(error)})`,
    );
  }

  /*
   * The origin may not be the companion server at all.
   *
   * When the frontend is hosted on a static host and the server runs on this machine,
   * the same-origin request lands on the static host, which answers with a page rather
   * than with our envelope. That is not a failed command — it is the signal that the
   * server is somewhere else, and the caller uses it to go looking.
   *
   * The companion server always answers `/__zuno/ipc` with JSON, so the content type
   * is the honest test. A status code is not: the server forwards the upstream's status
   * when a proxied request fails, and a 404 from YouTube is still our answer.
   */
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) {
    throw new ServerUnreachable(
      `${base || "this address"} is not the Zuno companion server (it answered ${response.status} ${contentType || "with no content type"})`,
    );
  }

  /*
   * The body is read as text rather than parsed by `response.json()`.
   *
   * A command that takes a while gets a newline from the server every fifteen seconds
   * while it runs, so the client does not give up on it for being quiet — and that
   * newline is in front of the JSON. JSON does not allow leading whitespace in the
   * strict sense, so it is trimmed off here rather than hoped for.
   */
  let payload: { result?: T; error?: string } | null = null;
  try {
    const text = await response.text();
    if (text.trim()) payload = JSON.parse(text.trim()) as { result?: T; error?: string };
  } catch {
    payload = null;
  }

  if (!response.ok || payload?.error) {
    throw new Error(payload?.error ?? `the server returned HTTP ${response.status}`);
  }
  return payload?.result as T;
}

/** Calls a command on the companion server. */
export async function invokeServer<T>(cmd: string, args: InvokeArgs = {}): Promise<T> {
  ensureServerEventStream();

  /*
   * The server was unreachable a moment ago. Trying again now would only produce the
   * same failure, and the app makes a great many calls.
   */
  if (unreachableSince && Date.now() - unreachableSince < UNREACHABLE_BACKOFF_MS) {
    throw new Error(unreachableMessage);
  }

  const base = serverBase();
  try {
    const result = await callServer<T>(base, cmd, args);
    unreachableSince = 0;
    unreachableMessage = "";
    return result;
  } catch (error) {
    if (!(error instanceof ServerUnreachable)) throw error;
    // The server is not on this origin. If the frontend is hosted separately, the server
    // is on this machine — try the loopback address and remember it if it answers.
    if (base) {
      unreachableSince = Date.now();
      unreachableMessage = error.message;
      throw error;
    }
    try {
      const result = await callServer<T>(LOCAL_SERVER_BASE, cmd, args);
      rememberServerBase(LOCAL_SERVER_BASE);
      unreachableSince = 0;
      unreachableMessage = "";
      return result;
    } catch (fallbackError) {
      /*
       * The message has to be about the attempt that actually failed — the loopback one.
       *
       * The outer error is the same-origin attempt, which says something unhelpful ("this
       * origin is not the Zuno companion server") when the real problem is that the
       * server is not running, or that the browser is not letting the page reach it.
       */
      const reason = fallbackError instanceof Error ? fallbackError.message : String(fallbackError);
      unreachableSince = Date.now();
      unreachableMessage =
        `The Zuno companion server is not reachable (${reason}). `
        + "Start it with `npm run web:server`, or run `npm run web` which starts it for you. "
        + "If this page is on a public address, your browser may also be blocking access to "
        + "this machine — allow the site to reach your local network.";
      throw new Error(unreachableMessage);
    }
  }
}

// ---------------------------------------------------------------------------
// Durable app settings — localStorage
// ---------------------------------------------------------------------------

const SETTINGS_PREFIX = "zuno.durable.";

function settingsKey(key: string): string {
  return `${SETTINGS_PREFIX}${key}`;
}

function readDurableSetting(key: string): unknown {
  try {
    const raw = localStorage.getItem(settingsKey(key));
    if (raw === null) return null;
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// File pickers and local files
// ---------------------------------------------------------------------------

/**
 * The File System Access API's handles, by the synthetic id the app stores in
 * localStorage.
 *
 * The desktop build stores filesystem *paths*. A browser cannot — the API hands back an
 * opaque handle that only survives in IndexedDB — so the web build stores a short id
 * instead and resolves it back to a handle here.
 */
const handleStore = new Map<string, FileSystemHandle>();

let handleCounter = 0;
function newHandleId(): string {
  handleCounter += 1;
  return `fsh-${Date.now().toString(36)}-${handleCounter.toString(36)}`;
}

/** Registers a handle so the app can refer to it by a string. */
export function registerHandle(handle: FileSystemHandle): string {
  const id = newHandleId();
  handleStore.set(id, handle);
  return id;
}

/** Resolves a synthetic id back to its handle. */
export function resolveHandle(id: string): FileSystemHandle | null {
  return handleStore.get(id) ?? null;
}

function extensionOf(name: string): string {
  const index = name.lastIndexOf(".");
  return index >= 0 ? name.slice(index).toLowerCase() : "";
}

const AUDIO_EXTENSIONS = new Set([".mp3", ".m4a", ".mp4", ".aac", ".flac", ".wav", ".ogg", ".oga", ".opus", ".webm"]);

function mimeForExtension(name: string): string {
  switch (extensionOf(name)) {
    case ".mp3": return "audio/mpeg";
    case ".m4a":
    case ".mp4": return "audio/mp4";
    case ".aac": return "audio/aac";
    case ".flac": return "audio/flac";
    case ".wav": return "audio/wav";
    case ".ogg":
    case ".oga": return "audio/ogg";
    case ".opus": return "audio/opus";
    case ".webm": return "audio/webm";
    default: return "application/octet-stream";
  }
}

async function collectAudioFiles(
  directory: FileSystemDirectoryHandle,
  out: { id: string; name: string; path: string; size: number; lastModified: number }[],
  prefix = "",
): Promise<void> {
  for await (const entry of directory.values()) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.kind === "directory") {
      await collectAudioFiles(entry as FileSystemDirectoryHandle, out, path);
    } else if (AUDIO_EXTENSIONS.has(extensionOf(entry.name))) {
      const file = await (entry as FileSystemFileHandle).getFile();
      out.push({
        id: registerHandle(entry as FileSystemFileHandle),
        name: entry.name,
        path,
        size: file.size,
        lastModified: file.lastModified,
      });
    }
  }
}

// ---------------------------------------------------------------------------
// The dispatcher
// ---------------------------------------------------------------------------

/** Commands the companion server owns. */
const SERVER_COMMANDS = new Set([
  "proxy_http_request",

  "load_youtube_music_cookie",
  "set_youtube_music_cookie",
  "sign_in_youtube_music",
  "refresh_youtube_music_cookie",
  "delete_youtube_music_cookie",
  "list_youtube_music_accounts",
  "switch_youtube_music_account",
  "remove_youtube_music_account",
  "update_youtube_music_account_profile",

  "fetch_audio_source",
  "media_source_published",
  "media_server_release",
  "fetch_youtube_music_audio",

  "offline_audio_save",
  "offline_audio_source",
  "offline_audio_has",
  "offline_audio_remove",
  "offline_audio_list",
  "offline_audio_stats",
  "offline_audio_prune",

  "discord_rpc_update",
  "discord_rpc_clear",

  "lastfm_auth_token",
  "lastfm_complete_auth",
  "lastfm_get_session",
  "lastfm_disconnect",
  "lastfm_update_now_playing",
  "lastfm_scrobble",

  "frontend_log",
  "desktop_environment",
  "app_runtime_info",
  "quit_app",
  "app_memory_report",
  "open_current_log",
]);

export async function invoke<T>(cmd: string, args: InvokeArgs = {}): Promise<T> {
  if (cmd === "media_server_release") {
    /*
     * The desktop build releases the media server's bodies once the Rust engine has taken
     * over: there, the engine decodes the audio itself and the bodies are only a cache the
     * `<audio>` element read from.
     *
     * In the browser they are the transport. The Web Audio engine's bytes come from those
     * bodies, and so do the tracks the data source publishes itself — a track on the Shemen
     * or First Love label is downloaded by the server, published, and only then handed to
     * the engine as a URL. Releasing them here would drop the body between the publish and
     * the fetch, and the song would fail with a 404.
     *
     * So the web build keeps them. The server's own cap is what bounds the memory.
     */
    await whenDecodesIdle();
    return 0 as T;
  }

  if (SERVER_COMMANDS.has(cmd)) {
    return invokeServer<T>(cmd, args);
  }

  switch (cmd) {
    // -- The Web Audio engine ----------------------------------------------
    //
    // These are the Rust native audio engine's commands, answered by the browser's
    // own audio graph. The names and shapes are identical, so `player/rustAudio.ts`
    // does not know the difference.

    case "native_audio_load":
      return (await nativeAudioLoad(
        String(args.trackId),
        args.source as RustAudioSource,
        Number(args.durationSec ?? 0),
        Boolean(args.standby),
      )) as T;

    case "native_audio_play":
      await nativeAudioPlay();
      return undefined as T;

    case "native_audio_pause":
      await nativeAudioPause();
      return undefined as T;

    case "native_audio_stop":
      await nativeAudioStop();
      return undefined as T;

    case "native_audio_seek":
      await nativeAudioSeek(Number(args.positionSec ?? 0));
      return undefined as T;

    case "native_audio_set_volume":
      await nativeAudioSetVolume(Number(args.volume ?? 1), Boolean(args.muted));
      return undefined as T;

    case "native_audio_set_rate":
      await nativeAudioSetRate(Number(args.rate ?? 1));
      return undefined as T;

    case "native_audio_set_equalizer":
      await nativeAudioSetEqualizer(Number(args.preampDb ?? 0), (args.bandsDb ?? []) as number[]);
      return undefined as T;

    case "native_audio_transition":
      return (await nativeAudioTransition(String(args.trackId), Number(args.fadeMs ?? 0))) as T;

    case "native_audio_play_standby":
      return (await nativeAudioPlayStandby(String(args.trackId), Number(args.volume ?? 1))) as T;

    case "native_audio_pause_standby":
      return (await nativeAudioPauseStandby(String(args.trackId))) as T;

    case "native_audio_seek_standby":
      return (await nativeAudioSeekStandby(String(args.trackId), Number(args.positionSec ?? 0))) as T;

    case "native_audio_set_deck_tempos":
      await nativeAudioSetDeckTempos(Number(args.activeTempo ?? 1), Number(args.standbyTempo ?? 1));
      return undefined as T;

    case "native_audio_set_deck_keylock":
      await nativeAudioSetDeckKeylock(Boolean(args.activeKeylock), Boolean(args.standbyKeylock));
      return undefined as T;

    case "native_audio_set_deck_key_shift":
      await nativeAudioSetDeckKeyShift(Number(args.activeShift ?? 0), Number(args.standbyShift ?? 0));
      return undefined as T;

    case "native_audio_set_deck_volumes":
      await nativeAudioSetDeckVolumes(Number(args.activeVolume ?? 1), Number(args.standbyVolume ?? 1));
      return undefined as T;

    case "native_audio_has_standby":
      return (await nativeAudioHasStandby(String(args.trackId))) as T;

    case "native_audio_drop_standby":
      await nativeAudioDropStandby();
      return undefined as T;

    case "native_audio_drop_active":
      await nativeAudioDropActive();
      return undefined as T;

    case "native_audio_list_output_devices":
      return (await nativeAudioListOutputDevices()) as T;

    case "native_audio_set_output_device":
      await nativeAudioSetOutputDevice(args.id === null || args.id === undefined ? null : String(args.id));
      return undefined as T;

    case "native_audio_waveform":
      return (await nativeAudioWaveform(
        String(args.trackId),
        (args.source ?? null) as RustAudioSource | null,
        Number(args.buckets ?? 256),
      )) as T;

    // -- Durable settings --------------------------------------------------

    case "app_setting_get": {
      const value = readDurableSetting(String(args.key));
      return (value === null ? null : value) as T;
    }

    case "app_setting_set": {
      localStorage.setItem(settingsKey(String(args.key)), JSON.stringify(args.value));
      return undefined as T;
    }

    case "app_setting_remove": {
      localStorage.removeItem(settingsKey(String(args.key)));
      return undefined as T;
    }

    case "app_settings_clear": {
      const keys: string[] = [];
      for (let index = 0; index < localStorage.length; index += 1) {
        const key = localStorage.key(index);
        if (key?.startsWith(SETTINGS_PREFIX)) keys.push(key);
      }
      for (const key of keys) localStorage.removeItem(key);
      return undefined as T;
    }

    // -- Data cache --------------------------------------------------------

    case "cache_get":
      return (await cacheGet(String(args.key))) as T;

    case "cache_set":
      return (await cacheSet(String(args.key), String(args.value))) as T;

    case "cache_stats":
      return (await cacheStats()) as T;

    case "cache_set_max_bytes":
      return (await cacheSetMaxBytes(Number(args.maxBytes))) as T;

    case "cache_clear":
      return (await cacheClear()) as T;

    // -- Text files (playlist import/export) --------------------------------

    case "read_text_file": {
      // The desktop build opens a file picker. Here the caller has already picked a
      // file, so the handle is passed in as `path`.
      const handle = resolveHandle(String(args.path));
      if (!handle || handle.kind !== "file") throw new Error("the chosen file is no longer available");
      const file = await (handle as FileSystemFileHandle).getFile();
      return (await file.text()) as T;
    }

    case "write_text_file": {
      const handle = resolveHandle(String(args.path));
      if (!handle || handle.kind !== "file") throw new Error("the chosen file is no longer available");
      const writable = await (handle as FileSystemFileHandle).createWritable();
      await writable.write(String(args.contents ?? ""));
      await writable.close();
      return undefined as T;
    }

    // -- Images ------------------------------------------------------------

    case "read_image_file": {
      const handle = resolveHandle(String(args.path));
      if (!handle || handle.kind !== "file") throw new Error("the chosen image is no longer available");
      const file = await (handle as FileSystemFileHandle).getFile();
      const buffer = new Uint8Array(await file.arrayBuffer());
      let binary = "";
      for (const byte of buffer) binary += String.fromCharCode(byte);
      return ({
        mimeType: file.type || "application/octet-stream",
        dataBase64: btoa(binary),
      }) as T;
    }

    // -- Local audio --------------------------------------------------------

    case "local_audio_scan": {
      const paths = Array.isArray(args.paths) ? (args.paths as string[]) : [];
      const files: {
        path: string;
        title: string;
        artist?: string;
        album?: string;
        durationSec?: number;
        hasArtwork: boolean;
      }[] = [];

      for (const path of paths) {
        const handle = resolveHandle(path);
        if (!handle) continue;
        if (handle.kind === "file") {
          const file = await (handle as FileSystemFileHandle).getFile();
          files.push({
            path,
            title: file.name.replace(/\.[^.]+$/, ""),
            album: "Local files",
            durationSec: undefined,
            hasArtwork: false,
          });
        } else {
          const collected: { id: string; name: string; path: string; size: number; lastModified: number }[] = [];
          await collectAudioFiles(handle as FileSystemDirectoryHandle, collected);
          for (const entry of collected) {
            files.push({
              path: entry.id,
              title: entry.name.replace(/\.[^.]+$/, ""),
              album: entry.path.includes("/") ? entry.path.split("/")[0] : "Local files",
              durationSec: undefined,
              hasArtwork: false,
            });
          }
        }
      }

      files.sort((a, b) => a.path.localeCompare(b.path));
      return files as T;
    }

    case "local_audio_read": {
      const handle = resolveHandle(String(args.path));
      if (!handle || handle.kind !== "file") throw new Error("local audio file is unavailable.");
      const file = await (handle as FileSystemFileHandle).getFile();
      const buffer = new Uint8Array(await file.arrayBuffer());
      let binary = "";
      for (const byte of buffer) binary += String.fromCharCode(byte);
      return ({
        bodyBase64: btoa(binary),
        mimeType: mimeForExtension(file.name),
      }) as T;
    }

    case "local_audio_artwork": {
      return null as T;
    }

    case "local_audio_read_tags": {
      // Tag reading is a library's job; the web build reports what it can cheaply.
      const handle = resolveHandle(String(args.path));
      if (!handle || handle.kind !== "file") throw new Error("local audio file is unavailable.");
      const file = await (handle as FileSystemFileHandle).getFile();
      return ({
        title: file.name.replace(/\.[^.]+$/, ""),
        artist: undefined,
        album: undefined,
        albumArtist: undefined,
        genre: undefined,
        trackNumber: undefined,
        year: undefined,
      }) as T;
    }

    case "local_audio_write_tags": {
      throw new Error("Writing tags to local files is not supported in the web build yet.");
    }

    case "local_audio_watch": {
      // There is no filesystem watcher in a browser. The app rescans when it regains
      // focus, which is the same coarse signal the desktop watcher sent.
      return undefined as T;
    }

    case "local_audio_unwatch": {
      return undefined as T;
    }

    default:
      throw new Error(`The web build has no implementation for the "${cmd}" command.`);
  }
}

/**
 * Whether the app is running inside Tauri.
 *
 * Always false here: the web build is a plain browser page, and the code that asks this
 * (the media-session bridge, mostly) uses it to choose between the OS integration and
 * the browser's own `navigator.mediaSession`.
 */
export function isTauri(): boolean {
  return false;
}

export { registerHandle as __registerHandle };
