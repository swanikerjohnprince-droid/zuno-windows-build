/**
 * Ranking for search results, shared by every source.
 *
 * The sources answer in whatever order they arrive — the user's own files, shemenmusic,
 * firstlovemusic and YouTube Music each have their own idea of what matters — so merged
 * results used to read as "whatever landed first". This ranks them by one measure instead:
 * how close the track is to what was typed.
 *
 * The scoring itself is `localMatchScore`, the same tier ladder the local index uses
 * (exact > prefix > substring > reverse, with a typo-tolerant tier underneath), so a match
 * means the same thing whichever source it came from.
 */

import type { Track } from "../datasource/types";
import { localMatchScore } from "./localSearch";

/**
 * How close one track is to the query: its best-matching field wins, so a song titled
 * "Get Lucky" answers "get lucky" exactly, and a song by an artist called "Daft Punk"
 * answers a "daft punk" query just as well.
 */
export function trackMatchScore(track: Track, query: string): number {
  let score = localMatchScore(track.title, query);
  if (track.artist) score = Math.max(score, localMatchScore(track.artist, query));
  if (track.album) score = Math.max(score, localMatchScore(track.album, query));
  return score;
}

/**
 * Orders tracks by closeness to the query, best first.
 *
 * Ties keep the order they arrived in, so a source's own relevance ranking survives
 * (YouTube Music's order for its own results, the local index's order for local files).
 * A stable sort does that on its own; the index tiebreak makes it explicit.
 */
export function rankSearchTracks<T extends Track>(tracks: readonly T[], query: string): T[] {
  const normalizedQuery = query.trim();
  if (!normalizedQuery || tracks.length < 2) return [...tracks];

  const scored = tracks.map((track, index) => ({
    track,
    index,
    score: trackMatchScore(track, normalizedQuery),
  }));
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.map((entry) => entry.track);
}
