/**
 * The frontend half of the Rust audio engine.
 *
 * Rust owns decoding, output and the clock; this module owns the invoke calls and the cached
 * position that makes them look synchronous. `AudioEngine` calls it and does not know it is
 * talking to another process.
 *
 * Position is pushed rather than polled: Rust emits `native-audio-position` every 250 ms, the
 * same cadence `PlayerController` ticks at. `getCurrentTime()` has to be synchronous — it is
 * read on every progress frame — so it answers from the last event rather than awaiting an
 * `invoke` that could not resolve in time anyway.
 */

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { logInternalWarn } from "../internal/logging";
import type { RustAudioSource } from "../datasource/types";

export type { RustAudioSource };

export type PositionEvent = {
  trackId: string;
  positionSec: number;
  durationSec: number;
};

type EndedEvent = { trackId: string };

/**
 * Dispatched on `window` when the Rust standby deck ran out of audio — its track finished, or its
 * stream died mid-play. DJ Mode's Deck B listens so it can reload/resume the deck instead of
 * showing a playing deck that is silently producing nothing.
 */
export const STANDBY_ENDED_EVENT = "zuno-dj-standby-ended";

let positionSec = 0;
let durationSec = 0;
let positionTrackId: string | null = null;
let endedListener: (() => void) | null = null;
let outputChangedListener: (() => void) | null = null;
let standbyEndedListener: ((event: PositionEvent) => void) | null = null;
let unlisten: Promise<UnlistenFn[]> | null = null;

/*
 * Subscribed once for the whole process, not once per engine.
 *
 * There is one Rust engine and one set of events, but a `PlayerController` — and therefore an
 * `AudioEngine` — exists per tab. Listeners per engine would each handle every event and the
 * `ended` callback would fire once per open tab, advancing the queue several times on one track
 * end. Which engine owns `ended` is decided by `setEndedListener`, and only the playback owner
 * ever sets it.
 */
function ensureListening(): Promise<UnlistenFn[]> {
  if (!unlisten) {
    unlisten = Promise.all([
      listen<PositionEvent>("native-audio-position", (event) => {
        positionTrackId = event.payload.trackId;
        positionSec = event.payload.positionSec;
        durationSec = event.payload.durationSec;
      }),
      // The OS default output moved and Rust reopened the stream on it, which empties both decks.
      // Subscribed here with the others (once per process) for the same reason: one engine, one
      // event, and a listener per tab would each try to recover the same lost track.
      listen("native-audio-output-changed", () => {
        outputChangedListener?.();
      }),
      listen<EndedEvent>("native-audio-ended", () => {
        // Zeroed after, not before: the listener needs the final position to tell a track that
        // finished from a stream that died.
        endedListener?.();
        positionSec = 0;
        positionTrackId = null;
      }),
      // The standby deck is not covered by `ended`: a cued deck whose stream died mid-play emptied
      // its sink with no signal at all, so it gets its own event, carrying where it stopped.
      listen<PositionEvent>("native-audio-standby-ended", (event) => {
        standbyEndedListener?.(event.payload);
      }),
    ]);
  }
  return unlisten;
}

export function setEndedListener(listener: (() => void) | null): void {
  endedListener = listener;
  if (listener) void ensureListening();
}

/** Called when Rust moved the stream to a new OS default output and both decks were emptied. */
export function setOutputChangedListener(listener: (() => void) | null): void {
  outputChangedListener = listener;
  if (listener) void ensureListening();
}

/**
 * Called when the Rust standby deck ran out of audio — the track finished or the stream died
 * mid-play — with the position and duration it stopped at.
 */
export function setStandbyEndedListener(listener: ((event: PositionEvent) => void) | null): void {
  standbyEndedListener = listener;
  if (listener) void ensureListening();
}

/**
 * Decodes a track onto a deck. `standby` targets the idle deck, which `transition` later swaps
 * to. Resolves with the duration Rust decoded, or `fallbackDurationSec` when the container
 * declares none.
 */
export async function load(
  trackId: string,
  source: RustAudioSource,
  fallbackDurationSec: number,
  standby = false,
): Promise<number> {
  await ensureListening();
  const duration = await invoke<number>("native_audio_load", {
    trackId,
    source,
    durationSec: fallbackDurationSec,
    standby,
  });
  if (!standby) {
    positionTrackId = trackId;
    positionSec = 0;
    durationSec = duration;
  }
  return duration;
}

export function play(): Promise<void> {
  return invoke("native_audio_play");
}

export function pause(): Promise<void> {
  return invoke("native_audio_pause");
}

export async function stop(): Promise<void> {
  positionSec = 0;
  durationSec = 0;
  positionTrackId = null;
  await invoke("native_audio_stop");
}

/** What one decode of a track yields for the DJ decks. */
export interface TrackAnalysis {
  /** `buckets` peaks across the whole track, each 0-255. */
  peaks: Uint8Array;
  /** `buckets` warmth values across the whole track, each 0-255: treble share over bass share. */
  spectral: Uint8Array;
  /** Measured tempo, or null when the track is too short or has no pulse to measure. */
  bpm: number | null;
  /** 0-1. Rhythm scored 0.6-0.8 in testing, noise 0.06: below ~0.5, do not trust `bpm`. */
  bpmConfidence: number;
  /** Seconds from the start of the audio to the first beat of the grid. */
  firstBeatSec: number;
  /** Length of the audio actually decoded; the grid is laid out against this. */
  durationSec: number;
  /** Measured key in Camelot notation ("8B" = C major, "8A" = A minor), or null when the track has
   * no clear key (too short, speech, noise). */
  key: string | null;
  /** 0-1. The winning key profile's correlation: below ~0.3, show the key as a guess ("CHECK"). */
  keyConfidence: number;
}

interface TrackAnalysisPayload {
  peaks: number[];
  /** Per bucket: how much of that moment is treble rather than bass (0-255). */
  spectral: number[];
  bpm: number | null;
  bpmConfidence: number;
  firstBeatSec: number;
  durationSec: number;
  key: string | null;
  keyConfidence: number;
}

/**
 * Waveform and tempo for a track, from a single decode: `buckets` peaks, plus BPM and beat grid.
 *
 * `source` is only for tracks whose bytes are on disk (`offline` / `file`). Pass `null` for a
 * streaming track: the Rust side then reads the buffer that track's own playback is already
 * filling, so nothing is downloaded a second time — and if the track has not been loaded onto
 * a deck yet it waits a few seconds for that to happen before giving up. A rejection means
 * "not available right now", not a fault; callers retry once the track is actually playing.
 */
export function analyseTrack(
  trackId: string,
  source: RustAudioSource | null,
  buckets: number,
): Promise<TrackAnalysis> {
  return invoke<TrackAnalysisPayload>("native_audio_waveform", { trackId, source, buckets }).then(
    (payload) => ({
      ...payload,
      peaks: Uint8Array.from(payload.peaks),
      spectral: Uint8Array.from(payload.spectral ?? []),
    }),
  );
}

export async function seek(seconds: number): Promise<void> {
  // Written through immediately so the progress bar does not snap back to the old position for
  // the up-to-250 ms before Rust's next event confirms the move.
  positionSec = Math.max(0, seconds);
  await invoke("native_audio_seek", { positionSec: positionSec });
}

export function setVolume(volume: number, muted: boolean): Promise<void> {
  return invoke("native_audio_set_volume", { volume, muted });
}

export function setRate(rate: number): Promise<void> {
  return invoke("native_audio_set_rate", { rate });
}

export type OutputDevice = { id: string; name: string; isDefault: boolean };

/** Devices cpal can currently see. Cheap — does not open a device or touch the audio thread. */
export function listOutputDevices(): Promise<OutputDevice[]> {
  return invoke<OutputDevice[]>("native_audio_list_output_devices");
}

/**
 * Switches the device the engine plays to, by the `id` `listOutputDevices` reported. `null` is
 * the OS default. Clears whatever was loaded if the audio thread was already running — the
 * caller reloads the current track the same way a dead stream recovers elsewhere in this file.
 */
export function setOutputDevice(id: string | null): Promise<void> {
  return invoke("native_audio_set_output_device", { id });
}

export function transition(trackId: string, fadeMs: number): Promise<boolean> {
  return invoke<boolean>("native_audio_transition", { trackId, fadeMs });
}

export function playStandby(trackId: string, volume: number): Promise<boolean> {
  return invoke<boolean>("native_audio_play_standby", { trackId, volume });
}

export function setDeckVolumes(activeVolume: number, standbyVolume: number): Promise<void> {
  return invoke("native_audio_set_deck_volumes", { activeVolume, standbyVolume });
}

/** Each deck's tempo as a multiplier on the track's own speed (1 = unchanged). */
export function setDeckTempos(activeTempo: number, standbyTempo: number): Promise<void> {
  return invoke("native_audio_set_deck_tempos", { activeTempo, standbyTempo });
}

/** Turns keylock (pitch-preserving tempo) on or off for each deck. */
export function setDeckKeylock(activeKeylock: boolean, standbyKeylock: boolean): Promise<void> {
  return invoke("native_audio_set_deck_keylock", { activeKeylock, standbyKeylock });
}

/**
 * Each deck's key shift in semitones (+ = sharper). With keylock on it moves only the pitch; with
 * keylock off it rides the resampler with the tempo, like a turntable.
 */
export function setDeckKeyShift(activeShift: number, standbyShift: number): Promise<void> {
  return invoke("native_audio_set_deck_key_shift", { activeShift, standbyShift });
}

export function pauseStandby(trackId: string): Promise<boolean> {
  return invoke<boolean>("native_audio_pause_standby", { trackId });
}

export function seekStandby(trackId: string, seconds: number): Promise<boolean> {
  return invoke<boolean>("native_audio_seek_standby", { trackId, positionSec: Math.max(0, seconds) });
}

export function hasStandby(trackId: string): Promise<boolean> {
  return invoke<boolean>("native_audio_has_standby", { trackId });
}

export function dropStandby(): Promise<void> {
  return invoke("native_audio_drop_standby");
}

/** Stops and clears the active deck only. See `Command::DropActive` on the Rust side. */
export function dropActive(): Promise<void> {
  return invoke("native_audio_drop_active");
}

/**
 * Drops the audio bodies the local media server is holding.
 *
 * Not strictly a Rust-engine call, but this is its only caller: the media server exists to feed
 * an `<audio>` element, and the Rust engine is the one path that has none. Lives here rather
 * than in a module of its own because one invoke does not need one.
 *
 * Resolves with how many bodies were dropped — zero when the app launched straight into the
 * Rust engine, because the server is lazy and was never started.
 */
export function releaseMediaServer(): Promise<number> {
  return invoke<number>("media_server_release");
}

export function getCurrentTime(): number {
  return positionSec;
}

export function getDuration(): number {
  return durationSec;
}

/** The track Rust last reported on, so a stale event for a skipped track can be ignored. */
export function getPositionTrackId(): string | null {
  return positionTrackId;
}

/** Records the deck swap on this side, since `transition` produces no load event. */
export function adoptTransitioned(trackId: string, duration: number): void {
  positionTrackId = trackId;
  positionSec = 0;
  durationSec = duration;
}

export function warn(context: string, error: unknown): void {
  logInternalWarn(context, {
    error: error instanceof Error ? error.message : String(error),
  });
}
