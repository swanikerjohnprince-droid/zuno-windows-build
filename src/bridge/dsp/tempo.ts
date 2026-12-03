/**
 * Tempo (BPM) and beat-grid measurement from decoded audio.
 *
 * A direct port of `src-tauri/src/tempo.rs`. The method is the usual one, kept small
 * enough to read:
 *
 * 1. While the track is decoded, turn it into an *onset envelope* — how suddenly the sound
 *    gets louder, ~200 times a second, in two bands. A kick drum shows up in the low band,
 *    hats and snares in the high one.
 * 2. Find the repeat period that best lines the envelope up with itself — a coarse search
 *    over 60-200 BPM, then a fine one around the best candidates, so the answer is good to
 *    ~0.01 BPM rather than the whole-BPM steps a frame-quantised autocorrelation gives.
 * 3. Slide a comb of that period along the low-band envelope to find where the beats fall,
 *    which gives the first beat and so a whole beat grid.
 */

/** How many onset-envelope frames per second. */
const ENVELOPE_HZ = 200;

const MIN_BPM = 60;
const MAX_BPM = 200;

/** Tracks shorter than this have too few beats to measure honestly. */
const MIN_SECONDS = 8;

/**
 * How much the high band (hats, snares, cymbals) counts next to the low band (kick, bass)
 * when deciding the beat.
 */
const HIGH_BAND_WEIGHT = 0.4;

/**
 * The high band's share when placing the beat grid. Small: the kick should decide where
 * beats are, but a syncopated kick pattern ties on the kick band alone, and the snares and
 * hats on the beat break that tie.
 */
const PHASE_HIGH_BAND_WEIGHT = 0.15;

export type Tempo = {
  bpm: number;
  /** 0..1. How much better the winning tempo fits than the typical candidate. */
  confidence: number;
  /** Seconds from the start of the audio to the first beat of the grid. */
  firstBeatSec: number;
};

/**
 * Turns mono samples into an onset envelope.
 *
 * Two bands: a low one for the kick and the bass, a high one for the hats and the snare.
 * Channels are averaged by the caller — a kick or snare is centred, and what cancels in
 * the average (wide, out-of-phase pads) is not what carries the tempo.
 */
export class OnsetBuilder {
  private readonly hop: number;
  private framesInHop = 0;
  private readonly lowCoeff: number;
  private readonly midCoeff: number;
  private low = 0;
  private mid = 0;
  private lowEnergy = 0;
  private highEnergy = 0;
  private prevLow = 0;
  private prevHigh = 0;
  private readonly lowOnsets: number[] = [];
  private readonly highOnsets: number[] = [];
  private readonly sampleRate: number;

  constructor(sampleRate: number) {
    const sr = Math.max(sampleRate, 8000);
    this.sampleRate = sampleRate;
    this.hop = Math.max(1, Math.round(sampleRate / ENVELOPE_HZ));
    const pole = (cutoffHz: number) => 1 - Math.exp((-2 * Math.PI * cutoffHz) / sr);
    this.lowCoeff = pole(150);
    this.midCoeff = pole(2500);
  }

  push(sample: number): void {
    this.low += this.lowCoeff * (sample - this.low);
    this.mid += this.midCoeff * (sample - this.mid);
    const high = sample - this.mid;
    this.lowEnergy += this.low * this.low;
    this.highEnergy += high * high;
    this.framesInHop += 1;

    if (this.framesInHop === this.hop) {
      const n = this.hop;
      const lowAmp = Math.sqrt(this.lowEnergy / n);
      const highAmp = Math.sqrt(this.highEnergy / n);
      // Half-wave rectified: only getting louder counts as an onset.
      this.lowOnsets.push(Math.max(0, lowAmp - this.prevLow));
      this.highOnsets.push(Math.max(0, highAmp - this.prevHigh));
      this.prevLow = lowAmp;
      this.prevHigh = highAmp;
      this.lowEnergy = 0;
      this.highEnergy = 0;
      this.framesInHop = 0;
    }
  }

  finish(): Tempo | null {
    const hz = this.sampleRate / this.hop;
    return estimate(this.lowOnsets, this.highOnsets, hz);
  }
}

/**
 * Compresses the envelope so one huge transient cannot outvote a hundred ordinary ones.
 */
function normalised(values: number[]): Float32Array {
  const out = new Float32Array(values.length);
  if (!values.length) return out;
  let mean = 0;
  for (const value of values) mean += value;
  mean /= values.length;
  if (mean <= Number.EPSILON) return out;
  for (let i = 0; i < values.length; i += 1) {
    out[i] = Math.log(1 + (4 * values[i]) / mean);
  }
  return out;
}

/** `values` read at a fractional index, linearly interpolated; zero outside. */
function at(values: Float32Array, index: number): number {
  if (index < 0) return 0;
  const i = Math.floor(index);
  if (i + 1 >= values.length) return 0;
  const f = index - i;
  return values[i] * (1 - f) + values[i + 1] * f;
}

/**
 * How much of the onset energy falls on a regular grid of `period` frames, at the best
 * offset.
 *
 * This is the question a tempo hypothesis actually has to answer: if the beat were here,
 * would the hits land on it? Compared with the mean over the whole track, a beat-locked
 * tempo scores well above 1 and a wrong one does not — including the 3:2 and 4:3 relatives
 * of the right tempo, whose grids miss most of the hits.
 */
function gridFit(onsets: Float32Array, period: number, offsetStep: number): { mean: number; offset: number } {
  const limit = onsets.length - 1;
  let bestMean = -Infinity;
  let bestOffset = 0;
  for (let offset = 0; offset < period; offset += offsetStep) {
    let sum = 0;
    let count = 0;
    for (let position = offset; position < limit; position += period) {
      sum += at(onsets, position);
      count += 1;
    }
    if (count > 0) {
      const mean = sum / count;
      if (mean > bestMean) {
        bestMean = mean;
        bestOffset = offset;
      }
    }
  }
  return { mean: bestMean, offset: bestOffset };
}

/**
 * A preference for tempos people actually make music at, so that when 70 and 140 fit
 * equally the answer is the likelier one.
 */
function prior(bpm: number): number {
  const octaves = Math.log2(bpm / 115);
  return Math.exp(-0.5 * (octaves / 0.7) * (octaves / 0.7));
}

/** Grid fit relative to the track's average onset level, weighted by how likely the tempo is. */
function tempoScore(onsets: Float32Array, hz: number, average: number, bpm: number, offsetStep: number): number {
  const { mean } = gridFit(onsets, (60 / bpm) * hz, offsetStep);
  return (mean / average) * prior(bpm);
}

/**
 * The same measure for the coarse search, taken over a few short stretches instead of the
 * whole track.
 *
 * Over two minutes the fit peak is only ~±0.02 BPM wide, so a coarse grid stepping 0.2
 * BPM can walk straight over the true tempo. Over a few seconds the peak is broad enough
 * for the grid to land on it. Averaging several stretches keeps one quiet or odd passage
 * from deciding it.
 */
const COARSE_STRETCH_SECONDS = 8;
const COARSE_STRETCHES = 4;

function coarseScore(onsets: Float32Array, hz: number, average: number, bpm: number): number {
  const length = Math.min(Math.floor(COARSE_STRETCH_SECONDS * hz), onsets.length);
  const period = (60 / bpm) * hz;
  const spare = onsets.length - length;
  let total = 0;
  for (let i = 0; i < COARSE_STRETCHES; i += 1) {
    const from = Math.floor((spare * i) / (COARSE_STRETCHES - 1));
    total += gridFit(onsets.subarray(from, from + length), period, 1).mean;
  }
  return (total / COARSE_STRETCHES) / average * prior(bpm);
}

/**
 * Analysing more than a couple of minutes buys no accuracy and costs time: the middle of
 * the track is taken, which also skips an intro with no beat and an outro that has faded
 * away.
 */
const MAX_ANALYSIS_SECONDS = 120;

export function estimate(lowInput: number[], highInput: number[], hz: number): Tempo | null {
  const total = Math.min(lowInput.length, highInput.length);
  if (total / hz < MIN_SECONDS) return null;

  const cap = Math.floor(MAX_ANALYSIS_SECONDS * hz);
  const start = Math.floor(Math.max(0, total - cap) / 2);
  const end = Math.min(start + cap, total);

  const low = normalised(lowInput.slice(start, end));
  const high = normalised(highInput.slice(start, end));
  const combined = new Float32Array(low.length);
  for (let i = 0; i < low.length; i += 1) combined[i] = low[i] + HIGH_BAND_WEIGHT * high[i];

  // Remove the slow trend (verses louder than intros) so the comparison is about pulse,
  // not loudness. ~1 s moving average.
  const window = Math.round(hz);
  const flat = new Float32Array(combined.length);
  let running = 0;
  for (let i = 0; i < combined.length; i += 1) {
    running += combined[i];
    if (i >= window) running -= combined[i - window];
    const span = Math.min(i + 1, window);
    flat[i] = Math.max(0, combined[i] - running / span);
  }

  let average = 0;
  for (const value of flat) average += value;
  average = Math.max(average / Math.max(1, flat.length), Number.EPSILON);

  // Coarse: every 0.2 BPM across the whole range, over short stretches.
  const coarse: { bpm: number; score: number }[] = [];
  for (let bpm = MIN_BPM; bpm <= MAX_BPM; bpm += 0.2) {
    coarse.push({ bpm, score: coarseScore(flat, hz, average, bpm) });
  }
  let meanScore = 0;
  for (const entry of coarse) meanScore += entry.score;
  meanScore /= Math.max(1, coarse.length);

  // The best few well-separated peaks go on to refinement, because the coarse winner is
  // sometimes an octave off the best one and the finer, half-frame offsets are a better
  // judge.
  const order = coarse.map((_, index) => index).sort((a, b) => coarse[b].score - coarse[a].score);
  const picked: number[] = [];
  for (const index of order) {
    const candidate = coarse[index].bpm;
    if (picked.every((p) => Math.abs(p - candidate) > 3)) picked.push(candidate);
    if (picked.length === 4) break;
  }

  // Fine: ±0.6 BPM around each, every 0.01 BPM, over the whole window, offsets half a
  // frame apart.
  let bestBpm = 0;
  let bestScore = -Infinity;
  for (const centre of picked) {
    for (let b = centre - 0.6; b <= centre + 0.6; b += 0.01) {
      if (b < MIN_BPM || b > MAX_BPM) continue;
      const score = tempoScore(flat, hz, average, b, 0.5);
      if (score > bestScore) {
        bestScore = score;
        bestBpm = b;
      }
    }
  }
  if (bestScore <= 0) return null;

  // How much better the winner fits than a typical candidate. A track with a real pulse
  // sits far above the field; noise and drones do not.
  const confidence = Math.min(1, Math.max(0, (bestScore - meanScore) / Math.max(bestScore, Number.EPSILON)));

  // Where the beats fall, taken from the kick band rather than from everything: a pattern
  // with a kick once a bar and hats on every half beat has four hats per kick, so the
  // combined envelope puts the "beat" on the hats, half a beat late.
  const period = (60 / bestBpm) * hz;
  const phaseEnvelope = new Float32Array(low.length);
  for (let i = 0; i < low.length; i += 1) {
    phaseEnvelope[i] = low[i] + PHASE_HIGH_BAND_WEIGHT * high[i];
  }
  let phaseMean = 0;
  for (const value of phaseEnvelope) phaseMean += value;
  phaseMean = Math.max(phaseMean / Math.max(1, phaseEnvelope.length), Number.EPSILON);
  const phase = gridFit(phaseEnvelope, period, 0.5);
  const offset = phase.mean / phaseMean >= 1.5 ? phase.offset : gridFit(flat, period, 0.5).offset;

  // Back from the analysed window to the start of the audio: the earliest beat at or
  // after 0.
  const periodSec = 60 / bestBpm;
  const firstBeat = (((offset + start) / hz) % periodSec + periodSec) % periodSec;

  return {
    bpm: Math.round(bestBpm * 100) / 100,
    confidence,
    firstBeatSec: firstBeat,
  };
}

/** The tempo of a mono track, or null when the track has too little pulse to measure. */
export function detectTempo(mono: Float32Array, sampleRate: number): Tempo | null {
  const builder = new OnsetBuilder(sampleRate);
  for (let i = 0; i < mono.length; i += 1) builder.push(mono[i]);
  return builder.finish();
}
