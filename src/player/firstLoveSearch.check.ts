/**
 * Self-check for the firstlovemusic.org matcher and id/url mapping. No test runner in this
 * project, so:
 *
 *   npm run check
 *
 * The point of the matcher is that a song answers to its title, its artist, its album and its
 * featured artists, that exact beats prefix beats substring, and that the stream id is the
 * uuid the track id carries — `/api/stream/<uuid>` is the only audio URL the site exposes.
 */
export {};

import {
  FLM_BASE_URL,
  FLM_SEARCH_LIMIT,
  FLM_TRACK_PREFIX,
  flmSongToTrack,
  flmStreamUrl,
  flmTrackId,
  matchFlmTracks,
  type FlmIndexTrack,
} from "./firstLoveSearch";

function check(condition: boolean, message: string): void {
  if (!condition) throw new Error(`FAILED: ${message}`);
}

function equal(actual: unknown, expected: unknown, message: string): void {
  check(actual === expected, `${message}: expected ${String(expected)}, got ${String(actual)}`);
}

function track(
  id: string,
  title: string,
  artist = "First Love Music",
  plays = 0,
  extra: Partial<FlmIndexTrack> = {},
): FlmIndexTrack {
  return { id, title, artist, durationSeconds: 285, totalPlays: plays, ...extra };
}

const tracks = [
  track("aaaa-1", "I Acknowledged My Sin", "First Love Music", 900, {
    featuredArtists: [{ name: "Aseda", slug: "aseda" }],
    albumTitle: "A Lovely Diamond",
    coverUrl: "/api/albums/a-lovely-diamond/cover?v=1",
  }),
  track("bbbb-2", "Only Jesus", "The Living Waters Singers", 5000, {
    albumTitle: "Only Jesus",
  }),
  track("cccc-3", "Going Deeper, Doing More", "First Love Music", 120, {
    featuredArtists: [{ name: "Georlynn", slug: "georlynn" }],
    albumTitle: "A Lovely Diamond",
  }),
  track("dddd-4", "1234 Jesus", "The Living Waters Singers", 915, {
    albumTitle: "Living Waters",
  }),
];

// --- field coverage ------------------------------------------------------------

equal(matchFlmTracks(tracks, "acknowledged my sin").map((t) => t.id).join(","), "aaaa-1", "title match");
equal(matchFlmTracks(tracks, "living waters singers").map((t) => t.id).join(","), "bbbb-2,dddd-4", "artist match");
equal(matchFlmTracks(tracks, "aseda").map((t) => t.id).join(","), "aaaa-1", "featured artist match");
equal(matchFlmTracks(tracks, "lovely diamond").map((t) => t.id).join(","), "aaaa-1,cccc-3", "album title match");

// --- ranking -------------------------------------------------------------------

const ranked = matchFlmTracks(
  [track("1", "Song", "A"), track("2", "Song 2", "B", 9999), track("3", "A Song About Songs", "C")],
  "song",
);
equal(ranked[0].id, "1", "exact match ranks first");
equal(ranked[1].id, "2", "prefix match ranks second, ahead of substring despite fewer plays");
equal(ranked[2].id, "3", "substring match ranks last");

const tie = matchFlmTracks([track("5", "Dream", "X", 10), track("6", "Dream", "Y", 500)], "dream");
equal(tie[0].id, "6", "equal scores break on play count");

// --- guards --------------------------------------------------------------------

equal(matchFlmTracks(tracks, "   ").length, 0, "blank query matches nothing");
equal(matchFlmTracks(tracks, "zzzz-nothing").length, 0, "nonsense query still matches nothing");
equal(matchFlmTracks([], "dream").length, 0, "empty index returns empty");

const many = Array.from({ length: 30 }, (_, i) => track(`t-${i}`, `Track ${i}`, "Various"));
equal(matchFlmTracks(many, "track").length, FLM_SEARCH_LIMIT, "results are capped at the limit");
equal(FLM_SEARCH_LIMIT, 12, "the cap is 12");

// --- ids and urls ----------------------------------------------------------------

equal(flmTrackId("aaaa-1"), "flm:aaaa-1", "track id carries the flm: prefix");
equal(
  flmStreamUrl("flm:aaaa-1"),
  `${FLM_BASE_URL}/api/stream/aaaa-1`,
  "stream url derives from the prefixed id",
);
equal(flmStreamUrl("aaaa-1"), `${FLM_BASE_URL}/api/stream/aaaa-1`, "bare uuid also works");
check(FLM_TRACK_PREFIX === "flm:", "the prefix is flm:");

// --- track mapping ----------------------------------------------------------------

const mapped = flmSongToTrack(track("aaaa-1", "I Acknowledged My Sin", "First Love Music", 900, {
  albumTitle: "A Lovely Diamond",
  durationSeconds: 285,
  coverUrl: "/api/albums/a-lovely-diamond/cover?v=1",
}));
equal(mapped.id, "flm:aaaa-1", "mapped track id");
equal(mapped.source, "flm", "mapped track source");
equal(mapped.title, "I Acknowledged My Sin", "mapped title");
equal(mapped.artist, "First Love Music", "mapped artist");
equal(mapped.album, "A Lovely Diamond", "mapped album title");
equal(mapped.durationSec, 285, "duration comes from durationSeconds");
equal(mapped.artworkUrl, `${FLM_BASE_URL}/api/albums/a-lovely-diamond/cover?v=1`, "relative cover becomes absolute");
equal(mapped.viewCount, 900, "play count carries over as viewCount");
check(!("localPath" in mapped), "an flm track carries no localPath");
check(!("downloadId" in mapped), "an flm track carries no downloadId — the uuid is the stream id");

const noCover = flmSongToTrack(track("bbbb-2", "Only Jesus"));
equal(noCover.artworkUrl, undefined, "missing cover stays undefined");
equal(noCover.artist, "First Love Music", "missing artist falls back to the label name");
