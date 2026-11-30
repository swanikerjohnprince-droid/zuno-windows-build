/**
 * One entry point for anything dropped on the app: an in-app drag (tracks, a playlist), OS
 * files and folders from the desktop, or a link dragged out of a browser.
 *
 * Shared by every drop zone — the queue panel, the DJ queue, and the window-level fallback in
 * App that catches a drop anywhere else — so they all import the same way: payload first, then
 * files (a file dragged out of a browser download page carries both a file and a URL, and the
 * local file is the one worth queueing), then a link.
 */

import type { Track } from "../datasource/types";
import { libraryController, playerController } from "../player/playerStore";
import { scanLocalAudioPaths } from "../player/localPlaylists";
import { logInternalError } from "../internal/logging";
import { droppedPaths, droppedUrl } from "./droppedDataTransfer";
import { readDragPayload, type ZunoDragPayload } from "./dragPayload";

/** Queue an in-app drag payload: tracks directly, a playlist by reading out all its tracks. */
export async function importZunoPayload(payload: ZunoDragPayload): Promise<void> {
  if (payload.kind === "tracks") {
    if (payload.tracks.length > 0) playerController.addTracksToQueue(payload.tracks);
    return;
  }
  try {
    const tracks: Track[] = await libraryController.getPlaylistTracks(payload.playlist);
    if (tracks.length > 0) playerController.addTracksToQueue(tracks);
  } catch (error) {
    logInternalError("dropImport.playlist failed", error);
  }
}

/**
 * OS files/folders: the same scan-and-queue path as "Add music from your PC" —
 * `local_audio_scan` takes plain file paths as well as folders.
 */
export async function importDroppedPaths(paths: string[]): Promise<void> {
  if (paths.length === 0) return;
  try {
    const tracks = await scanLocalAudioPaths(paths);
    if (tracks.length > 0) playerController.addTracksToQueue(tracks);
  } catch (error) {
    logInternalError("dropImport.paths failed", error);
  }
}

/**
 * A link dragged out of a browser: resolved like a pasted link, and when it names a track that
 * track goes on the queue. Anything else (playlists, artists, non-YouTube URLs) is ignored —
 * the search box already opens those.
 */
export async function importDroppedLink(url: string): Promise<void> {
  try {
    const resolved = await libraryController.resolveLink(url);
    if (!resolved || resolved.kind !== "track") return;
    const track = await libraryController.getTrack(resolved.id);
    playerController.addToQueue(track);
  } catch (error) {
    logInternalError("dropImport.link failed", error);
  }
}

/**
 * Reads a drop's DataTransfer and queues whatever it carries. Returns what was found, so a
 * caller can decide whether the drop was worth highlighting.
 */
export function importDropDataTransfer(
  dataTransfer: DataTransfer,
): "payload" | "paths" | "url" | null {
  const payload = readDragPayload(dataTransfer);
  if (payload) {
    void importZunoPayload(payload);
    return "payload";
  }
  const paths = droppedPaths(dataTransfer);
  if (paths.length > 0) {
    void importDroppedPaths(paths);
    return "paths";
  }
  const url = droppedUrl(dataTransfer);
  if (url) {
    void importDroppedLink(url);
    return "url";
  }
  return null;
}
