import type { Track } from "../datasource/types";
import { tauriFetch } from "../datasource/youtube/tauriFetch";
import { logInternalWarn } from "../internal/logging";
import { localMatchScore } from "./localSearch";

/**
 * firstlovemusic.org as a track source: the label's own catalog, served by the site's JSON
 * API and streamed as plain mp3s.
 *
 * The catalog is enumerated through `GET /api/tracks` (paginated, 100 per page max) and cached
 * in memory and in localStorage for a day; searching then happens purely in the webview with
 * the same ranking the local-file search uses, so FLM results interleave with both on equal
 * footing. Tracks carry `source: "flm"` and ids `flm:<uuid>`, where the uuid is the track's
 * stream id — the same value `/api/stream/<uuid>` serves the audio for (a 302 to the mp3 on
 * the label's audio host, which the Rust downloader follows).
 */

export const FLM_BASE_URL = "https://firstlovemusic.org";
export const FLM_TRACK_PREFIX = "flm:";
export const FLM_SEARCH_LIMIT = 12;

/** One entry of `GET /api/tracks`. Field names are the site's own API keys. */
export interface FlmIndexTrack {
  /** Stream uuid — stable, used as the track id and inside `/api/stream/<uuid>`. */
  id: string;
  slug?: string;
  trackNumber?: number;
  title: string;
  artist?: string;
  artistSlug?: string;
  featuredArtists?: { name?: string; slug?: string }[];
  /** Duration in seconds. */
  durationSeconds?: number;
  /** Album cover, site-relative (e.g. `/api/albums/<slug>/cover?v=…`). */
  coverUrl?: string;
  /** Site-relative stream URL; the uuid inside it is the track id. */
  streamUrl?: string;
  albumSlug?: string;
  albumTitle?: string;
  year?: number | null;
  totalDownloads?: number;
  /** The site's own popularity signal; ties in search break on it. */
  totalPlays?: number;
  hasLyrics?: boolean;
}

export function flmTrackId(uuid: string): string {
  return `${FLM_TRACK_PREFIX}${uuid}`;
}

/**
 * The stream endpoint for an FLM track. It answers with a redirect to the actual mp3, which
 * the Rust audio downloader (`fetch_audio_source`) follows; the webview never loads it
 * directly.
 */
export function flmStreamUrl(trackId: string): string {
  const uuid = trackId.startsWith(FLM_TRACK_PREFIX)
    ? trackId.slice(FLM_TRACK_PREFIX.length)
    : trackId;
  return `${FLM_BASE_URL}/api/stream/${uuid}`;
}

function absoluteUrl(path: string | undefined): string | undefined {
  return path ? `${FLM_BASE_URL}${path}` : undefined;
}

export function flmSongToTrack(item: FlmIndexTrack): Track {
  return {
    id: flmTrackId(item.id),
    source: "flm",
    title: item.title,
    artist: item.artist ?? "First Love Music",
    album: item.albumTitle,
    durationSec: item.durationSeconds,
    artworkUrl: absoluteUrl(item.coverUrl),
    viewCount: item.totalPlays,
  };
}

/**
 * Pure matcher, exported so the self-check can drive it. Scores title, artist, album title
 * and featured artists with the same scale as the local-file search, so FLM results rank on
 * the same footing as everything else; ties break on play count, the site's popularity signal.
 */
export function matchFlmTracks(
  tracks: readonly FlmIndexTrack[],
  query: string,
  limit = FLM_SEARCH_LIMIT,
): FlmIndexTrack[] {
  const q = query.trim();
  if (!q) return [];
  const scored: Array<{ item: FlmIndexTrack; score: number }> = [];
  for (const item of tracks) {
    let score = Math.max(
      localMatchScore(item.title ?? "", q),
      localMatchScore(item.artist ?? "", q),
      localMatchScore(item.albumTitle ?? "", q),
    );
    for (const featured of item.featuredArtists ?? []) {
      score = Math.max(score, localMatchScore(featured.name ?? "", q));
    }
    if (score > 0) scored.push({ item, score });
  }
  scored.sort((a, b) => b.score - a.score || (b.item.totalPlays ?? 0) - (a.item.totalPlays ?? 0));
  return scored.slice(0, limit).map((entry) => entry.item);
}

const INDEX_CACHE_KEY = "zuno-flm-index-v1";
const INDEX_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const RETRY_MS = 30_000;
const TRACKS_PAGE_SIZE = 100;

let cachedTracks: FlmIndexTrack[] | null = null;
let indexInFlight: Promise<FlmIndexTrack[]> | null = null;
let indexLastFailureAt = 0;

function isValidIndexTrack(value: unknown): value is FlmIndexTrack {
  const item = value as FlmIndexTrack;
  return Boolean(
    item
    && typeof item.id === "string"
    && item.id.length > 0
    && typeof item.title === "string",
  );
}

function readCachedIndex(): FlmIndexTrack[] | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(INDEX_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { fetchedAt?: unknown; tracks?: unknown };
    if (!parsed || typeof parsed.fetchedAt !== "number" || !Array.isArray(parsed.tracks)) return null;
    if (Date.now() - parsed.fetchedAt > INDEX_CACHE_TTL_MS) return null;
    const tracks = parsed.tracks.filter(isValidIndexTrack);
    return tracks.length > 0 ? tracks : null;
  } catch {
    return null;
  }
}

/** One page of `GET /api/tracks`; the endpoint caps `pageSize` at 100. */
async function fetchTracksPage(page: number): Promise<{ items: FlmIndexTrack[]; total: number }> {
  const url = `${FLM_BASE_URL}/api/tracks?page=${page}&pageSize=${TRACKS_PAGE_SIZE}`;
  const response = await tauriFetch(url, { timeoutMs: 20_000 });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const json = await response.json() as { items?: unknown; total?: unknown };
  const items = Array.isArray(json.items) ? json.items.filter(isValidIndexTrack) : [];
  const total = typeof json.total === "number" ? json.total : items.length;
  return { items, total };
}

async function fetchIndex(): Promise<FlmIndexTrack[]> {
  const first = await fetchTracksPage(1);
  const tracks = [...first.items];
  const totalPages = Math.max(1, Math.ceil(first.total / TRACKS_PAGE_SIZE));
  // Pages past the first are fetched in order but settle concurrently; the catalog is small.
  const rest = await Promise.all(
    Array.from({ length: totalPages - 1 }, (_, i) => fetchTracksPage(i + 2)),
  );
  for (const page of rest) tracks.push(...page.items);
  // Dedupe by stream uuid in case the catalog shifts between page reads.
  const seen = new Set<string>();
  const unique = tracks.filter((item) => (seen.has(item.id) ? false : (seen.add(item.id), true)));
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(INDEX_CACHE_KEY, JSON.stringify({ fetchedAt: Date.now(), tracks: unique }));
    }
  } catch {
    // A full or blocked localStorage just means no disk cache; memory still works.
  }
  return unique;
}

/**
 * The catalog, loaded once per session and served from localStorage across launches. A failed
 * fetch keeps whatever cache exists and is retried at most once per {@link RETRY_MS}.
 */
export function ensureFlmIndex(): Promise<FlmIndexTrack[]> {
  if (cachedTracks && cachedTracks.length > 0) return Promise.resolve(cachedTracks);
  if (indexInFlight) return indexInFlight;
  if (indexLastFailureAt && Date.now() - indexLastFailureAt < RETRY_MS && cachedTracks) {
    return Promise.resolve(cachedTracks);
  }
  indexInFlight = (async () => {
    const diskCache = readCachedIndex();
    if (diskCache) cachedTracks = diskCache;
    try {
      const tracks = await fetchIndex();
      cachedTracks = tracks;
      indexLastFailureAt = 0;
      return tracks;
    } catch (error) {
      indexLastFailureAt = Date.now();
      logInternalWarn("firstLoveSearch index fetch failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      cachedTracks = cachedTracks ?? [];
      return cachedTracks;
    }
  })().finally(() => {
    indexInFlight = null;
  });
  return indexInFlight;
}

/** Global search hook: FLM matches for a query, ranked like every other source. */
export async function searchFlmTracks(query: string): Promise<Track[]> {
  const q = query.trim();
  if (!q) return [];
  const tracks = await ensureFlmIndex();
  if (tracks.length === 0) return [];
  return matchFlmTracks(tracks, q).map(flmSongToTrack);
}

/** Resolves an `flm:<uuid>` track id back to its Track, for the player's metadata path. */
export async function getFlmTrackById(trackId: string): Promise<Track | null> {
  if (!trackId.startsWith(FLM_TRACK_PREFIX)) return null;
  const tracks = await ensureFlmIndex();
  const uuid = trackId.slice(FLM_TRACK_PREFIX.length);
  const item = tracks.find((entry) => entry.id === uuid);
  if (!item) return null;
  return flmSongToTrack(item);
}

/** The tab's landing list: the label's most-played songs. */
export async function popularFlmTracks(limit = 50): Promise<Track[]> {
  const tracks = await ensureFlmIndex();
  return [...tracks]
    .sort((a, b) => (b.totalPlays ?? 0) - (a.totalPlays ?? 0))
    .slice(0, limit)
    .map(flmSongToTrack);
}

/** Warms the cache at app startup so the first search is instant. */
export function initFlmIndex(): void {
  void ensureFlmIndex();
}
