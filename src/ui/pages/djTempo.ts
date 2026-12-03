/**
 * Tempo maths for DJ Mode, kept free of React and Tauri so it can be checked on its own
 * (`djTempo.check.ts`). Everything here is arithmetic on three numbers per deck: the track's own
 * BPM, the tempo fader's percent offset, and the global playback rate (Settings' speed control,
 * which multiplies with the fader).
 */

/** Pitch-fader ranges, ± percent. 8 is a turntable's default; 50 is for matching distant tempos. */
export const TEMPO_RANGES = [8, 16, 50] as const;
export type TempoRange = (typeof TEMPO_RANGES)[number];
export const DEFAULT_TEMPO_RANGE: TempoRange = 8;

/**
 * Below this a measured BPM is shown as a guess, not a reading. Against synthetic music with a
 * known tempo, real rhythm scored 0.6-0.8 and white noise 0.06.
 */
export const RELIABLE_CONFIDENCE = 0.5;

/** The tempos worth offering: outside this, a number is a mistake, not music. */
export const MIN_BPM = 30;
export const MAX_BPM = 300;

/** The multiplier the engine wants for a fader percent: +5% is 1.05. */
export function tempoRatio(percent: number): number {
  return 1 + percent / 100;
}

export function clampPercent(percent: number, range: number): number {
  return Math.max(-range, Math.min(range, percent));
}

/**
 * How close to zero the fader has to be to snap onto the track's own tempo. The fader's step is
 * 0.1, so anything under half a percent reads as "at zero" while dragging.
 */
export const TEMPO_SNAP_PERCENT = 0.5;

/** The fader percent with the snap-to-original applied: within TEMPO_SNAP_PERCENT of zero it is 0. */
export function snapPercent(percent: number): number {
  return Math.abs(percent) < TEMPO_SNAP_PERCENT ? 0 : percent;
}

/** The BPM actually heard: the track's own, scaled by the global rate and the deck's fader. */
export function heardBpm(bpm: number, percent: number, globalRate = 1): number {
  return bpm * globalRate * tempoRatio(percent);
}

/** A BPM the person set (tap, half, double) wins over the measured one. */
export function resolveBpm(measured: number | null, override: number | undefined): number | null {
  return override ?? measured;
}

/** For when the measurement landed an octave high; leaves the BPM alone if halving would go silly. */
export function halveBpm(bpm: number): number {
  const half = bpm / 2;
  return half >= MIN_BPM ? half : bpm;
}

/** For when the measurement landed an octave low. */
export function doubleBpm(bpm: number): number {
  const twice = bpm * 2;
  return twice <= MAX_BPM ? twice : bpm;
}

const TAP_RESET_MS = 2000;
const TAP_KEEP = 8;

/**
 * Tap tempo. Taps further apart than two seconds start a fresh count; the BPM is the average
 * over everything kept, end to end — one wobbly tap moves it by a fraction of itself, where
 * averaging each gap separately would let it swing. Needs three taps (two gaps) to say anything.
 */
export function registerTap(taps: number[], now: number): { taps: number[]; bpm: number | null } {
  const last = taps[taps.length - 1];
  const continuing = last !== undefined && now - last <= TAP_RESET_MS ? taps : [];
  const next = [...continuing, now].slice(-TAP_KEEP);
  if (next.length < 3) return { taps: next, bpm: null };
  const interval = (next[next.length - 1] - next[0]) / (next.length - 1);
  const bpm = 60000 / interval;
  if (!(bpm >= MIN_BPM && bpm <= MAX_BPM)) return { taps: next, bpm: null };
  return { taps: next, bpm: Math.round(bpm * 10) / 10 };
}

export interface SyncResult {
  /** The fader position that gets there, clamped to the range. */
  percent: number;
  /** Which multiple of the target it matched: a 70 BPM track syncs to a 140 BPM one at ×0.5. */
  multiple: 0.5 | 1 | 2;
  /** False when the exact match needs more than the range allows; `percent` is then the nearest. */
  inRange: boolean;
}

/**
 * The fader percent that makes a deck whose track is `ownBpm` sound at `targetHeardBpm`.
 *
 * Considers the target as it is, doubled and halved and takes whichever needs the smallest move:
 * matching 70 BPM to 140 by dragging the fader +100% is never what anyone wants when ×2 lines the
 * beats up with a nudge.
 */
export function syncPercent(
  ownBpm: number,
  targetHeardBpm: number,
  range: number,
  globalRate = 1,
): SyncResult | null {
  if (!(ownBpm > 0) || !(targetHeardBpm > 0) || !(globalRate > 0)) return null;
  let best: { percent: number; multiple: 0.5 | 1 | 2 } | null = null;
  for (const multiple of [1, 2, 0.5] as const) {
    const percent = ((targetHeardBpm * multiple) / (ownBpm * globalRate) - 1) * 100;
    if (best === null || Math.abs(percent) < Math.abs(best.percent)) best = { percent, multiple };
  }
  if (best === null) return null;
  return {
    percent: clampPercent(best.percent, range),
    multiple: best.multiple,
    inRange: Math.abs(best.percent) <= range,
  };
}

/** Beat times, in seconds, across the track — for drawing the grid. */
export function beatTimes(firstBeatSec: number, bpm: number, durationSec: number, limit = 6000): number[] {
  if (!(bpm > 0) || !(durationSec > 0)) return [];
  const spacing = 60 / bpm;
  const beats: number[] = [];
  for (let time = firstBeatSec; time <= durationSec && beats.length < limit; time += spacing) {
    beats.push(time);
  }
  return beats;
}

export function formatBpm(bpm: number | null): string {
  return bpm === null ? "—" : bpm.toFixed(1);
}

export function formatPercent(percent: number): string {
  if (Math.abs(percent) < 0.05) return "0.0%";
  return `${percent > 0 ? "+" : ""}${percent.toFixed(1)}%`;
}

const MAX_SAVED_OVERRIDES = 500;

/** Reads saved BPM overrides, ignoring anything that is not a plausible BPM for a track id. */
export function parseBpmOverrides(raw: string | null): Record<string, number> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const result: Record<string, number> = {};
    for (const [id, value] of Object.entries(parsed)) {
      if (typeof value === "number" && Number.isFinite(value) && value >= MIN_BPM && value <= MAX_BPM) {
        result[id] = value;
      }
    }
    return result;
  } catch {
    return {};
  }
}

/** Keeps the most recently set overrides: insertion order is recency, and the list is bounded. */
export function serializeBpmOverrides(overrides: Record<string, number>): string {
  const entries = Object.entries(overrides).slice(-MAX_SAVED_OVERRIDES);
  return JSON.stringify(Object.fromEntries(entries));
}

/** Keylock is on unless it was switched off — Mixxx defaults it on, per deck. */
export const DEFAULT_KEYLOCK: [boolean, boolean] = [true, true];
export const KEYLOCK_STORAGE_KEY = "zuno.dj.keylock";

/**
 * Reads the saved per-deck keylock switches. Anything unreadable or not a switch map leaves both
 * on, the default.
 */
export function parseKeylock(raw: string | null): [boolean, boolean] {
  if (!raw) return [...DEFAULT_KEYLOCK];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return [...DEFAULT_KEYLOCK];
    const switches = parsed as Record<string, unknown>;
    return [switches.A !== false, switches.B !== false];
  } catch {
    return [...DEFAULT_KEYLOCK];
  }
}

/** Only two states per deck exist, so this is just the pair, spelled out. */
export function serializeKeylock(keylock: [boolean, boolean]): string {
  return JSON.stringify({ A: keylock[0], B: keylock[1] });
}

/**
 * Below this a measured key is shown as a guess ("CHECK"), not a reading. Key profiles correlate
 * loosely even on tonal music, so the line is lower than the BPM one.
 */
export const RELIABLE_KEY_CONFIDENCE = 0.3;

/** Key shift limits, in semitones: one octave either way, same as the engine clamps to. */
export const MIN_KEY_SHIFT = -12;
export const MAX_KEY_SHIFT = 12;

/** No shift unless one was set — a key change is always a deliberate move. */
export const DEFAULT_KEY_SHIFT: Record<string, number> = {};
export const KEY_SHIFT_STORAGE_KEY = "zuno.dj.keyShift";

export function clampKeyShift(shift: number): number {
  return Math.max(MIN_KEY_SHIFT, Math.min(MAX_KEY_SHIFT, Math.round(shift)));
}

/**
 * The key shift of the track `trackId`, in semitones: a key change is a property of the *track*,
 * like the tempo fader — a mix promotes Deck B to Deck A and the track keeps the key it was
 * shifted to, so the deck it lands on must sound (and report) that same shift.
 */
export function keyShiftOf(shifts: Record<string, number>, trackId: string | null): number {
  return trackId === null ? 0 : (shifts[trackId] ?? 0);
}

const MAX_SAVED_KEY_SHIFTS = 500;

/** Reads the saved per-track key shifts, ignoring anything that is not a plausible semitone shift. */
export function parseKeyShift(raw: string | null): Record<string, number> {
  if (!raw) return { ...DEFAULT_KEY_SHIFT };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const result: Record<string, number> = {};
    for (const [id, value] of Object.entries(parsed)) {
      if (typeof value === "number" && Number.isFinite(value)) result[id] = clampKeyShift(value);
    }
    return result;
  } catch {
    return {};
  }
}

/** Keeps the most recently set shifts: insertion order is recency, and the list is bounded. */
export function serializeKeyShift(keyShift: Record<string, number>): string {
  const entries = Object.entries(keyShift).slice(-MAX_SAVED_KEY_SHIFTS);
  return JSON.stringify(Object.fromEntries(entries));
}

/**
 * Camelot wheel maths, mirroring `keydetect.rs` on the Rust side. The wheel runs by fifths, so a
 * pitch class p (0 = C) sits at position (p * 7) mod 12; major keys label that position with the
 * number 8-12-1-7 on the clock plus "B", minors share their relative major's number with "A".
 */
export function camelotFromPc(pc: number, major: boolean): string {
  const p = major ? pc : (pc + 3) % 12;
  const fifths = (p * 7) % 12;
  const number = ((fifths + 7) % 12) + 1;
  return `${number}${major ? "B" : "A"}`;
}

/** Parses a Camelot label ("8B") back to its pitch class and mode; null when malformed. */
export function parseCamelot(label: string): { pc: number; major: boolean } | null {
  const match = /^([1-9]|1[0-2])([AB])$/.exec(label);
  if (!match) return null;
  const number = Number(match[1]);
  const major = match[2] === "B";
  const fifths = ((number - 8) % 12 + 12) % 12;
  let pc = (fifths * 7) % 12;
  if (!major) pc = ((pc - 3) % 12 + 12) % 12;
  return { pc, major };
}

/** The label `shift` semitones away from `label` along the chromatic scale. */
export function shiftCamelot(label: string, shift: number): string | null {
  const parsed = parseCamelot(label);
  if (!parsed) return null;
  const pc = (((parsed.pc + shift) % 12) + 12) % 12;
  return camelotFromPc(pc, parsed.major);
}

/**
 * The note names a Camelot label stands for, in the spelling musicians use: sharps written as
 * flats ("D♭" rather than "C♯"), major as the bare note ("C"), minor with an "m" ("Am") — the
 * shorthand Rekordbox and Traktor use. Null when the label is not a Camelot label.
 */
const NOTE_NAMES = ["C", "D♭", "D", "E♭", "E", "F", "G♭", "G", "A♭", "A", "B♭", "B"];

/** The note name of a Camelot label: "8B" is "C", "8A" is "Am". */
export function keyNoteLabel(label: string): string | null {
  const parsed = parseCamelot(label);
  if (!parsed) return null;
  const name = NOTE_NAMES[parsed.pc];
  return parsed.major ? name : `${name}m`;
}

/**
 * The bucket range a waveform row covers: the strip runs top to bottom, so a row is a slice of
 * the track's time. Returns the first bucket and one past the last.
 */
export function bucketRangeFor(
  time: number,
  rowSpan: number,
  durationSec: number,
  bucketCount: number,
): { from: number; to: number } {
  if (bucketCount <= 0 || durationSec <= 0) return { from: 0, to: 0 };
  // A row past the end of the track (the last row of a window that overhangs it) still has to
  // land inside the buckets, or the range would run backwards.
  const from = Math.min(bucketCount - 1, Math.max(0, Math.floor((time / durationSec) * bucketCount)));
  const to = Math.min(bucketCount, Math.max(from + 1, Math.ceil(((time + rowSpan) / durationSec) * bucketCount)));
  return { from, to };
}

/**
 * The colour band a moment belongs to, 0 (coolest, all bass) to `bandCount - 1` (warmest, all
 * treble). The warmth value is the treble share of that moment's energy, 0-255.
 */
export function warmthBand(warmth: number, bandCount: number): number {
  if (bandCount <= 1) return 0;
  const band = Math.floor((warmth / 255) * bandCount);
  return Math.min(bandCount - 1, Math.max(0, band));
}

export type KeyRelation = "same" | "relative" | "fifth" | "clash";

/**
 * How two keys sit on the Camelot wheel: same position, one step apart (a fifth, same mode),
 * opposite (relative major/minor), or anything else. Wheel position counts minors at their
 * relative major's spot plus 12, so the distance between any two labels is 0-12.
 */
export function keyRelation(a: string, b: string): KeyRelation | null {
  const pa = parseCamelot(a);
  const pb = parseCamelot(b);
  if (!pa || !pb) return null;
  const wheelPos = (k: { pc: number; major: boolean }): number => {
    const p = k.major ? k.pc : (k.pc + 3) % 12;
    return (p * 7) % 12 + (k.major ? 12 : 0);
  };
  const d = Math.abs(wheelPos(pa) - wheelPos(pb));
  const distance = Math.min(d, 24 - d);
  if (distance === 0) return "same";
  if (distance === 12) return "relative";
  if (distance === 1 && pa.major === pb.major) return "fifth";
  return "clash";
}

export function keyRelationLabel(relation: KeyRelation): string {
  switch (relation) {
    case "same":
      return "same key";
    case "relative":
      return "relative (minor/major)";
    case "fifth":
      return "a fifth apart";
    case "clash":
      return "clashing";
  }
}

/**
 * The 12 keys of `label`'s own mode, in Camelot wheel order starting at `label` itself (each step
 * is a fifth, the most compatible move). A pure pitch shift can only reach keys of the same mode,
 * so the key dropdown offers exactly these. Null when `label` is not a Camelot label.
 */
export function camelotWheelFrom(label: string): string[] | null {
  const parsed = parseCamelot(label);
  if (!parsed) return null;
  const wheel: string[] = [];
  for (let step = 0; step < 12; step += 1) {
    wheel.push(camelotFromPc((parsed.pc + step * 7) % 12, parsed.major));
  }
  return wheel;
}

/**
 * The key shift in semitones that turns key `from` into key `to` (same mode), taking the shortest
 * way round the chromatic scale: -6..=6. Null when either label is malformed or the modes differ
 * (a pitch shift cannot change major into minor).
 */
export function keyShiftBetween(from: string, to: string): number | null {
  const a = parseCamelot(from);
  const b = parseCamelot(to);
  if (!a || !b || a.major !== b.major) return null;
  let distance = (b.pc - a.pc) % 12;
  if (distance > 6) distance -= 12;
  if (distance < -6) distance += 12;
  return distance;
}
