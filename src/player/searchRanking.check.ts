/**
 * Self-check for search ranking: the closest match leads, ties keep the order the sources
 * arrived in, and a track that matches nothing sinks below the ones that do.
 *
 *   npm run check
 */
export {};

import { rankSearchTracks, trackMatchScore } from "./searchRanking";
import type { Track } from "../datasource/types";

function equal(actual: unknown, expected: unknown, message: string): void {
  if (actual !== expected) {
    throw new Error(`FAILED: ${message}\n  expected: ${JSON.stringify(expected)}\n  actual:   ${JSON.stringify(actual)}`);
  }
}

function equalArray(actual: unknown[], expected: unknown[], message: string): void {
  equal(JSON.stringify(actual), JSON.stringify(expected), message);
}

function track(id: string, title: string, artist = "", album = ""): Track {
  return { id, source: "youtube", title, artist, album };
}

// --- scoring ---

equal(trackMatchScore(track("a", "Get Lucky", "Daft Punk"), "get lucky"), 4, "an exact title match scores 4");
equal(trackMatchScore(track("a", "One More Time", "Daft Punk"), "daft punk"), 4, "an exact artist match scores 4");
equal(trackMatchScore(track("a", "Discovery", "Daft Punk", "Discovery"), "discovery"), 4, "an exact album match scores 4");
equal(
  trackMatchScore(track("a", "Get Lucky", "Daft Punk"), "get luck"),
  3,
  "a prefix match scores below an exact one",
);
equal(
  trackMatchScore(track("a", "Get Lucky", "Daft Punk"), "lucky"),
  2,
  "a substring match scores below a prefix one",
);
equal(
  trackMatchScore(track("a", "Get Lucky", "Daft Punk"), "something else entirely"),
  0,
  "a track that matches nothing scores 0",
);

// --- ranking ---

const local = track("local", "Sandstorm", "Darude");
const remote = track("remote", "Sandstorm", "Darude");
const unrelated = track("other", "Sunflowers", "Post Malone");
const results = rankSearchTracks([unrelated, local, remote], "sandstorm");
equalArray(results.map((entry) => entry.id), ["local", "remote", "other"], "the exact matches lead, the unrelated one sinks");

equalArray(
  rankSearchTracks([unrelated, local], "sandstorm").map((entry) => entry.id),
  ["local", "other"],
  "a matching track overtakes a non-matching one that arrived first",
);

equalArray(
  rankSearchTracks([local, remote], "sandstorm").map((entry) => entry.id),
  ["local", "remote"],
  "equal scores keep the order the results arrived in",
);

equalArray(
  rankSearchTracks([local, remote], "nothing at all").map((entry) => entry.id),
  ["local", "remote"],
  "when nothing matches, the original order survives",
);

equalArray(
  rankSearchTracks([unrelated], "sandstorm").map((entry) => entry.id),
  ["other"],
  "a single result is returned as it is",
);

equalArray(
  rankSearchTracks([], "sandstorm"),
  [],
  "no results stay no results",
);
