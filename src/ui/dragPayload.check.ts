/**
 * Self-check for the in-app drag payload MIME: a written payload reads back intact, foreign
 * and malformed payloads read as null so the caller falls through to files/links, and the
 * text fallback is set for drops outside the app.
 *
 *   npm run check
 */
export {};

import { ZUNO_DRAG_MIME, readDragPayload, writeDragPayload } from "./dragPayload";
import type { Playlist, Track } from "../datasource/types";

function equal(actual: unknown, expected: unknown, message: string): void {
  if (actual !== expected) {
    throw new Error(`FAILED: ${message}\n  expected: ${JSON.stringify(expected)}\n  actual:   ${JSON.stringify(actual)}`);
  }
}

function stubDataTransfer(): DataTransfer & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    setData: (type: string, value: string) => void store.set(type, value),
    getData: (type: string) => store.get(type) ?? "",
    effectAllowed: "",
  } as unknown as DataTransfer & { store: Map<string, string> };
}

const track: Track = { id: "abc", source: "youtube", title: "Song", artist: "Artist" };
const playlist: Playlist = { id: "PL1", title: "Mix", owner: "me" };

// --- tracks round-trip ---

const tracksTransfer = stubDataTransfer();
writeDragPayload(tracksTransfer, { kind: "tracks", tracks: [track, { ...track, id: "def" }] });
const tracksPayload = readDragPayload(tracksTransfer);
equal(tracksPayload?.kind, "tracks", "tracks payload reads back");
equal(JSON.stringify((tracksPayload as { tracks: Track[] }).tracks.map((t) => t.id)), '["abc","def"]', "both tracks survive");
equal(tracksTransfer.getData("text/plain"), "2 tracks", "multi-track fallback names the count");
equal(tracksTransfer.effectAllowed, "copy", "effectAllowed is copy");

const singleTransfer = stubDataTransfer();
writeDragPayload(singleTransfer, { kind: "tracks", tracks: [track] });
equal(singleTransfer.getData("text/plain"), "Song — Artist", "single-track fallback is title and artist");

// --- playlist round-trip ---

const playlistTransfer = stubDataTransfer();
writeDragPayload(playlistTransfer, { kind: "playlist", playlist });
const playlistPayload = readDragPayload(playlistTransfer);
equal(playlistPayload?.kind, "playlist", "playlist payload reads back");
equal((playlistPayload as { playlist: Playlist }).playlist.id, "PL1", "playlist id survives");
equal(playlistTransfer.getData("text/plain"), "Playlist: Mix", "playlist fallback names the playlist");

// --- foreign / malformed payloads ---

equal(readDragPayload(stubDataTransfer()), null, "an empty drag has no payload");

const foreign = stubDataTransfer();
foreign.setData(ZUNO_DRAG_MIME, JSON.stringify({ kind: "something-else" }));
equal(readDragPayload(foreign), null, "an unknown kind is not a payload");

const malformed = stubDataTransfer();
malformed.setData(ZUNO_DRAG_MIME, "{not json");
equal(readDragPayload(malformed), null, "unparseable json is not a payload");

const noTracks = stubDataTransfer();
noTracks.setData(ZUNO_DRAG_MIME, JSON.stringify({ kind: "tracks", tracks: [] }));
equal(readDragPayload(noTracks), null, "an empty track list is not a payload");

const badTrack = stubDataTransfer();
badTrack.setData(ZUNO_DRAG_MIME, JSON.stringify({ kind: "tracks", tracks: [{ id: 42 }] }));
equal(readDragPayload(badTrack), null, "a track without a string id is not a payload");

const notZuno = stubDataTransfer();
notZuno.setData("text/plain", "https://youtu.be/dQw4w9WgXcQ");
equal(readDragPayload(notZuno), null, "a plain external drag has no payload");
