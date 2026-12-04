/**
 * Self-check for the waveform's frequency colouring: a bass-heavy passage reads warm, a
 * bright one reads cool, and silence reads neutral.
 *
 *   npm run check
 */
export {};

import { framesPerChunk, measureWarmth } from "./waveform";

function equal(actual: unknown, expected: unknown, message: string): void {
  if (actual !== expected) {
    throw new Error(`FAILED: ${message}\n  expected: ${JSON.stringify(expected)}\n  actual:   ${JSON.stringify(actual)}`);
  }
}

function isTrue(condition: boolean, message: string): void {
  if (!condition) throw new Error(`FAILED: ${message}`);
}

const SAMPLE_RATE = 48_000;

/** A sine of `hz`, `seconds` long. */
function sine(hz: number, seconds: number, amplitude = 0.5): Float32Array {
  const frames = Math.round(SAMPLE_RATE * seconds);
  const out = new Float32Array(frames);
  for (let frame = 0; frame < frames; frame += 1) {
    out[frame] = amplitude * Math.sin((2 * Math.PI * hz * frame) / SAMPLE_RATE);
  }
  return out;
}

// -- the chunk size --------------------------------------------------------

equal(framesPerChunk(SAMPLE_RATE), 240, "a chunk is five milliseconds at 48 kHz");
equal(framesPerChunk(8_000), 40, "a chunk is five milliseconds at 8 kHz");
isTrue(framesPerChunk(100) >= 1, "a chunk is never shorter than one frame");

// -- the measure -----------------------------------------------------------

const bass = measureWarmth(sine(80, 2), SAMPLE_RATE, 8);
const treble = measureWarmth(sine(8_000, 2), SAMPLE_RATE, 8);
const silence = measureWarmth(new Float32Array(SAMPLE_RATE * 2), SAMPLE_RATE, 8);

isTrue(bass.every((warmth) => warmth < 40), `80 Hz reads as bass (${bass.join(", ")})`);
isTrue(treble.every((warmth) => warmth > 220), `8 kHz reads as treble (${treble.join(", ")})`);
isTrue(
  silence.every((warmth) => warmth === 128),
  `silence reads as neutral (${silence.join(", ")})`,
);

equal(bass.length, 8, "the measure has one bucket per bucket asked for");
equal(measureWarmth(sine(80, 2), SAMPLE_RATE, 8).length, 8, "the measure is stable");

// -- a track that changes ----------------------------------------------------

/* The first half is bass and the second half is treble, so the buckets at the end have
   to be warmer than the ones at the start. */
const mixed = new Float32Array(SAMPLE_RATE * 4);
const half = SAMPLE_RATE * 2;
for (let frame = 0; frame < half; frame += 1) {
  mixed[frame] = 0.5 * Math.sin((2 * Math.PI * 80 * frame) / SAMPLE_RATE);
}
for (let frame = half; frame < mixed.length; frame += 1) {
  mixed[frame] = 0.5 * Math.sin((2 * Math.PI * 8_000 * (frame - half)) / SAMPLE_RATE);
}
const halves = measureWarmth(mixed, SAMPLE_RATE, 8);
const first = halves.slice(0, 4);
const last = halves.slice(4);
isTrue(
  Math.min(...last) > Math.max(...first),
  `the bright half reads brighter than the dark one (${halves.join(", ")})`,
);

// -- the edges ---------------------------------------------------------------

equal(measureWarmth(new Float32Array(0), SAMPLE_RATE, 8).length, 8, "an empty signal still has buckets");
isTrue(
  measureWarmth(new Float32Array(0), SAMPLE_RATE, 8).every((warmth) => warmth === 128),
  "an empty signal reads as neutral",
);
equal(measureWarmth(sine(80, 2), SAMPLE_RATE, 2).length, 8, "too few buckets asked for is raised to eight");
equal(measureWarmth(sine(80, 2), SAMPLE_RATE, 9_000).length, 4096, "too many buckets asked for is capped");
