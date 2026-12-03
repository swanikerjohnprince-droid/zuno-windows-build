/**
 * Key detection: a track's musical key from the same single decode that measures the tempo.
 *
 * A direct port of `src-tauri/src/keydetect.rs`. A 12-bin chroma (pitch-class) profile is
 * accumulated over the track with a small radix-2 FFT, then correlated against the
 * Krumhansl-Kessler major/minor key profiles rotated to each of the 12 roots — the classic
 * Krumhansl-Schmuckler algorithm, the same family Mixxx's key analyzer uses. The best root
 * and mode win, reported in Camelot wheel notation ("8B" = C major, "8A" = A minor),
 * because that is the notation DJ software displays.
 */

import { fft } from "./fft";

/** FFT frame length. ~93 ms at 44.1 kHz: long enough to resolve semitones above ~55 Hz. */
const FRAME = 4096;
/** Hop between frames: half the frame, so windows overlap 50%. */
const HOP = 2048;
/** How much audio feeds the chroma profile. More buys little and costs time on long files. */
const MAX_ANALYSIS_SECONDS = 120;
/** Lowest frequency that carries usable pitch information (A1); below it is rumble. */
const MIN_HZ = 55;
/** Highest frequency folded into chroma; above it is mostly air and hiss. */
const MAX_HZ = 5000;
/** Windows below this say nothing about a key. */
const MIN_FRAMES = 8;

/** Krumhansl-Kessler key profiles, indexed by semitone above the tonic. */
const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

export type DetectedKey = {
  /** Pitch class of the tonic: 0 = C .. 11 = B. */
  pc: number;
  major: boolean;
  /** Pearson correlation of the winning profile, 0-1. */
  confidence: number;
  /** Camelot wheel label: "8B" is C major, "8A" its relative minor A minor. */
  camelot: string;
};

/**
 * Camelot wheel label.
 *
 * The wheel runs by fifths, so the tonic's position on it is its pitch class times 7
 * (mod 12); major keys sit at 8-12-1-7 on the clock, minors at the same numbers one
 * letter over.
 */
export function camelot(pc: number, major: boolean): string {
  let pitch = pc;
  if (!major) pitch = (pitch + 3) % 12;
  const fifths = (pitch * 7) % 12;
  const number = ((fifths + 7) % 12) + 1;
  return `${number}${major ? "B" : "A"}`;
}

/** Pearson correlation of two equal-length vectors. */
function pearson(a: Float32Array | number[], b: Float32Array | number[]): number {
  const n = a.length;
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < n; i += 1) {
    ma += a[i];
    mb += b[i];
  }
  ma /= n;
  mb /= n;
  let num = 0;
  let va = 0;
  let vb = 0;
  for (let i = 0; i < n; i += 1) {
    const da = a[i] - ma;
    const db = b[i] - mb;
    num += da * db;
    va += da * da;
    vb += db * db;
  }
  return num / Math.sqrt(Math.max(va * vb, Number.EPSILON));
}

/**
 * Accumulates a chroma profile from mono samples, one window at a time.
 *
 * The window is reused across frames, which is what keeps this affordable in a browser:
 * one 4096-point FFT per 2048 samples of audio.
 */
export class ChromaBuilder {
  private readonly sampleRate: number;
  private readonly window: Float32Array;
  private readonly buffer: Float32Array;
  private filled = 0;
  private readonly chroma = new Float32Array(12);
  private frames = 0;
  private seen = 0;
  private readonly cap: number;
  private readonly re: Float32Array;
  private readonly im: Float32Array;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.window = new Float32Array(FRAME);
    for (let i = 0; i < FRAME; i += 1) {
      this.window[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / FRAME));
    }
    this.buffer = new Float32Array(FRAME);
    this.cap = Math.floor(MAX_ANALYSIS_SECONDS * sampleRate);
    this.re = new Float32Array(FRAME);
    this.im = new Float32Array(FRAME);
  }

  /** One mono sample. Past the analysis cap the sample is ignored. */
  push(sample: number): void {
    if (this.seen >= this.cap) return;
    this.seen += 1;
    this.buffer[this.filled] = sample;
    this.filled += 1;
    if (this.filled === FRAME) {
      this.accumulate();
      this.buffer.copyWithin(HOP, 0);
      this.filled = FRAME - HOP;
    }
  }

  private accumulate(): void {
    const { re, im, window, buffer } = this;
    for (let i = 0; i < FRAME; i += 1) {
      re[i] = buffer[i] * window[i];
      im[i] = 0;
    }
    fft(re, im);

    const binHz = this.sampleRate / FRAME;
    const maxHz = Math.min(MAX_HZ, this.sampleRate / 2);
    for (let k = 1; k < FRAME / 2; k += 1) {
      const freq = k * binHz;
      if (freq < MIN_HZ || freq > maxHz) continue;
      const mag = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
      // Log compression, so one loud bass note cannot drown the chord above it. A4 = 440 Hz
      // is pitch class 9 (A), hence the +9.
      const pc = (Math.round(12 * Math.log2(freq / 440)) + 9) % 12;
      this.chroma[(pc + 12) % 12] += Math.log1p(mag);
    }
    this.frames += 1;
  }

  /** The best-matching key, or null when too little was heard to say anything. */
  finish(): DetectedKey | null {
    if (this.frames < MIN_FRAMES) return null;

    let norm = 0;
    for (const value of this.chroma) norm += value * value;
    norm = Math.sqrt(norm);
    if (norm < Number.EPSILON) return null;

    const chroma = new Float32Array(12);
    for (let i = 0; i < 12; i += 1) chroma[i] = this.chroma[i] / norm;

    let bestPc = 0;
    let bestMajor = true;
    let bestScore = -Infinity;
    for (let tonic = 0; tonic < 12; tonic += 1) {
      for (const major of [true, false]) {
        const profile = major ? MAJOR_PROFILE : MINOR_PROFILE;
        const rotated = new Float32Array(12);
        for (let c = 0; c < 12; c += 1) rotated[c] = profile[(c + 12 - tonic) % 12];
        const score = pearson(chroma, rotated);
        if (score > bestScore) {
          bestScore = score;
          bestPc = tonic;
          bestMajor = major;
        }
      }
    }

    return {
      pc: bestPc,
      major: bestMajor,
      confidence: Math.min(1, Math.max(0, bestScore)),
      camelot: camelot(bestPc, bestMajor),
    };
  }
}

/** The key of a mono track, or null when the track says nothing about one. */
export function detectKey(mono: Float32Array, sampleRate: number): DetectedKey | null {
  const builder = new ChromaBuilder(sampleRate);
  for (let i = 0; i < mono.length; i += 1) builder.push(mono[i]);
  return builder.finish();
}
