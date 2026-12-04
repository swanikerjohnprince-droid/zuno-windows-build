/**
 * The waveform's frequency colouring.
 *
 * Every bucket of the waveform is drawn in the colour of the moment it shows: warm for a
 * bass-heavy passage, bright for a bright one. The measure is the share of that moment's
 * energy that is treble rather than bass.
 *
 * The split is made with two one-pole filters — a low-pass at 250 Hz for the bass, and a
 * low-pass at 2 kHz whose difference from the signal is the treble. A full filterbank
 * would be exact and far more expensive; two one-poles cost nothing per sample and are
 * enough to tell a bass-heavy passage from a bright one.
 *
 * This is the browser's port of the Rust engine's measure, and the two agree.
 */

/** The bass corner, in hertz. */
const BASS_HZ = 250;

/** The treble corner, in hertz. */
const TREBLE_HZ = 2000;

/**
 * How long a chunk of the analysis is, in milliseconds.
 *
 * Five milliseconds is fine enough that a zoomed-in strip shows the real envelope of a
 * transient instead of a staircase of blocks.
 */
export const CHUNK_MS = 5;

/** How many frames a chunk holds at this sample rate. */
export function framesPerChunk(sampleRate: number): number {
  return Math.max(1, Math.floor(sampleRate / (1000 / CHUNK_MS)));
}

/**
 * The warmth of each bucket of a track, 0-255.
 *
 * 0 is all bass, 128 is neutral, and 255 is all treble. A silent bucket is left neutral
 * rather than being called "all bass".
 */
export function measureWarmth(mono: Float32Array, sampleRate: number, buckets: number): number[] {
  const count = Math.min(Math.max(buckets, 8), 4096);
  const warmth = new Array<number>(count).fill(128);
  if (mono.length === 0) return warmth;

  const perChunk = framesPerChunk(sampleRate);
  const alphaBass = (2 * Math.PI * BASS_HZ) / sampleRate;
  const alphaTreble = (2 * Math.PI * TREBLE_HZ) / sampleRate;

  // The bass and treble energy of each chunk.
  const chunkBass: number[] = [];
  const chunkTreble: number[] = [];
  let bassState = 0;
  let trebleState = 0;
  let bassSum = 0;
  let trebleSum = 0;

  for (let frame = 0; frame < mono.length; frame += 1) {
    const sample = mono[frame];
    bassState += alphaBass * (sample - bassState);
    trebleState += alphaTreble * (sample - trebleState);
    const bass = bassState;
    const treble = sample - trebleState;
    bassSum += bass * bass;
    trebleSum += treble * treble;
    if ((frame + 1) % perChunk === 0) {
      chunkBass.push(bassSum);
      chunkTreble.push(trebleSum);
      bassSum = 0;
      trebleSum = 0;
    }
  }
  if (mono.length % perChunk !== 0) {
    chunkBass.push(bassSum);
    chunkTreble.push(trebleSum);
  }

  const total = chunkBass.length;
  for (let bucket = 0; bucket < count; bucket += 1) {
    const from = Math.floor((bucket * total) / count);
    const to = Math.min(Math.max(Math.floor(((bucket + 1) * total) / count), from + 1), total);
    let bass = 0;
    let treble = 0;
    for (let index = from; index < to; index += 1) {
      bass += chunkBass[index];
      treble += chunkTreble[index];
    }
    const energy = bass + treble;
    const share = energy > 1e-9 ? treble / energy : 0.5;
    warmth[bucket] = Math.round(Math.min(1, Math.max(0, share)) * 255);
  }

  return warmth;
}
