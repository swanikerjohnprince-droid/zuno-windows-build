/**
 * In-app drag payloads, carried under one custom MIME so a drag that starts inside Zuno — a
 * track row, a sidebar playlist — can be read back on any drop target inside Zuno (the queue
 * panel, the DJ queue) without re-fetching anything.
 *
 * The full objects ride in the payload on purpose: a local file's track has no id a remote
 * lookup could resolve, so ids alone would not survive the trip. A plain-text fallback is set
 * too, so the same drag still means something dropped outside the app.
 *
 * The webview's own drag-drop handler is off (`dragDropEnabled: false` in tauri.conf.json), so
 * WebView2 runs native HTML5 drag-and-drop and custom MIME types pass through untouched.
 */

import type { Playlist, Track } from "../datasource/types";

export const ZUNO_DRAG_MIME = "application/x-zuno";

export type ZunoDragPayload =
  | { kind: "tracks"; tracks: Track[] }
  | { kind: "playlist"; playlist: Playlist };

function isTrackLike(value: unknown): value is Track {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as { id?: unknown; title?: unknown };
  return typeof candidate.id === "string" && typeof candidate.title === "string";
}

function isPlaylistLike(value: unknown): value is Playlist {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as { id?: unknown; title?: unknown };
  return typeof candidate.id === "string" && typeof candidate.title === "string";
}

/** Stamps a drag with a Zuno payload plus a human-readable text fallback. */
export function writeDragPayload(dataTransfer: DataTransfer, payload: ZunoDragPayload): void {
  dataTransfer.setData(ZUNO_DRAG_MIME, JSON.stringify(payload));
  dataTransfer.effectAllowed = "copy";
  if (payload.kind === "tracks") {
    const first = payload.tracks[0];
    if (!first) return;
    dataTransfer.setData(
      "text/plain",
      payload.tracks.length === 1
        ? `${first.title} — ${first.artist}`
        : `${payload.tracks.length} tracks`,
    );
  } else {
    dataTransfer.setData("text/plain", `Playlist: ${payload.playlist.title}`);
  }
}

/**
 * Reads a Zuno payload off a drop. Returns null for anything else — external drags, and
 * payloads that do not parse, so the caller falls through to files and links.
 */
export function readDragPayload(dataTransfer: DataTransfer): ZunoDragPayload | null {
  const raw = dataTransfer.getData(ZUNO_DRAG_MIME);
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const candidate = parsed as { kind?: unknown; tracks?: unknown; playlist?: unknown };
  if (candidate.kind === "tracks" && Array.isArray(candidate.tracks)
    && candidate.tracks.length > 0 && candidate.tracks.every(isTrackLike)) {
    return { kind: "tracks", tracks: candidate.tracks };
  }
  if (candidate.kind === "playlist" && isPlaylistLike(candidate.playlist)) {
    return { kind: "playlist", playlist: candidate.playlist };
  }
  return null;
}
