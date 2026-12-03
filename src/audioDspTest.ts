/**
 * The audio DSP test.
 *
 * Runs the WSOLA deck processor through an offline audio context and measures what comes
 * out of it: the pitch of a 440 Hz tone, and how long the result lasts. Those two numbers
 * are what the DJ feature set is made of — a tempo fader that holds the pitch (keylock),
 * one that does not (a turntable), and a key shift that moves the pitch without moving
 * the time.
 *
 * It is a page rather than a unit test because the processor is an `AudioWorklet`, and
 * that only exists inside a browser's audio rendering thread.
 *
 * Open `/audio-dsp-test.html` on a running build, or run it headless:
 *
 * ```sh
 * chrome --headless=new --dump-dom --virtual-time-budget=20000 \
 *   http://127.0.0.1:8787/audio-dsp-test.html
 * ```
 */

import workletSource from "./bridge/dsp/wsolaWorklet.js?raw";

const SAMPLE_RATE = 48_000;
const TONE_HZ = 440;
const INPUT_SECONDS = 2;

/** How far the measured pitch may sit from the expected one. */
const HZ_TOLERANCE = 12;
/** How far the measured length may sit from the expected one. */
const SECONDS_TOLERANCE = 0.15;

type Measurement = {
  /** The pitch of the tone that came out, in hertz. */
  hz: number;
  /** How long the tone lasted, in seconds. */
  seconds: number;
  /** The loudest sample, so a silent output is obvious. */
  peak: number;
};

type Case = {
  name: string;
  playbackRate: number;
  stretch: number;
  resample: number;
  expectHz: number;
  expectSeconds: number;
  /** What the case is for, in one line. */
  about: string;
};

const CASES: Case[] = [
  {
    name: "passthrough",
    playbackRate: 1,
    stretch: 1,
    resample: 1,
    expectHz: TONE_HZ,
    expectSeconds: INPUT_SECONDS,
    about: "Nothing is changed: the tone comes out as it went in.",
  },
  {
    name: "turntable",
    playbackRate: 1.1,
    stretch: 1,
    resample: 1,
    expectHz: TONE_HZ * 1.1,
    expectSeconds: INPUT_SECONDS / 1.1,
    about: "The tempo fader without keylock: the pitch rides the speed, like a record.",
  },
  {
    name: "keylock",
    playbackRate: 1.1,
    stretch: 1.1,
    resample: 1 / 1.1,
    expectHz: TONE_HZ,
    expectSeconds: INPUT_SECONDS / 1.1,
    about: "The tempo fader with keylock: the time moves, the pitch stays.",
  },
  {
    name: "key shift",
    playbackRate: 1,
    stretch: 0.5,
    resample: 2,
    expectHz: TONE_HZ * 2,
    expectSeconds: INPUT_SECONDS,
    about: "A key shift up an octave: the pitch doubles, the time does not move.",
  },
];

/** A tone to push through the processor. */
function toneBuffer(ctx: BaseAudioContext): AudioBuffer {
  const buffer = ctx.createBuffer(1, SAMPLE_RATE * INPUT_SECONDS, SAMPLE_RATE);
  const data = buffer.getChannelData(0);
  for (let frame = 0; frame < data.length; frame += 1) {
    data[frame] = Math.sin((2 * Math.PI * TONE_HZ * frame) / SAMPLE_RATE) * 0.5;
  }
  return buffer;
}

/**
 * The pitch and the length of a tone.
 *
 * The pitch comes from the zero crossings in the middle of the tone, where the WSOLA's
 * overlap has settled; the length from the first and last audible sample.
 */
function measure(data: Float32Array): Measurement {
  let first = -1;
  let last = -1;
  let peak = 0;
  for (let frame = 0; frame < data.length; frame += 1) {
    const magnitude = Math.abs(data[frame]);
    if (magnitude > peak) peak = magnitude;
    if (magnitude > 1e-3) {
      if (first < 0) first = frame;
      last = frame;
    }
  }
  if (first < 0 || last <= first) return { hz: 0, seconds: 0, peak };

  // The middle 60% of the tone: the ends carry the processor's start-up and tail.
  const from = first + Math.floor((last - first) * 0.2);
  const to = first + Math.floor((last - first) * 0.8);
  let crossings = 0;
  for (let frame = from + 1; frame < to; frame += 1) {
    if ((data[frame - 1] < 0 && data[frame] >= 0) || (data[frame - 1] >= 0 && data[frame] < 0)) {
      crossings += 1;
    }
  }
  const seconds = (to - from) / SAMPLE_RATE;
  const hz = crossings / 2 / seconds;
  return { hz, seconds: (last - first) / SAMPLE_RATE, peak };
}

/** Runs one case through an offline context and measures the result. */
async function runCase(testCase: Case, moduleUrl: string): Promise<Measurement> {
  const length = Math.ceil(SAMPLE_RATE * (INPUT_SECONDS + 1));
  const ctx = new OfflineAudioContext(1, length, SAMPLE_RATE);
  await ctx.audioWorklet.addModule(moduleUrl);

  const source = ctx.createBufferSource();
  source.buffer = toneBuffer(ctx);
  source.playbackRate.value = testCase.playbackRate;

  const worklet = new AudioWorkletNode(ctx, "zuno-deck", {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [1],
  });
  worklet.parameters.get("stretch")!.value = testCase.stretch;
  worklet.parameters.get("resample")!.value = testCase.resample;

  source.connect(worklet);
  worklet.connect(ctx.destination);
  source.start(0);

  const rendered = await ctx.startRendering();
  return measure(rendered.getChannelData(0));
}

async function main(): Promise<void> {
  const out = document.getElementById("out") as HTMLPreElement | null;
  const lines: string[] = [];

  const blob = new Blob([workletSource], { type: "application/javascript" });
  const moduleUrl = URL.createObjectURL(blob);
  let failures = 0;

  try {
    for (const testCase of CASES) {
      let result: Measurement;
      try {
        result = await runCase(testCase, moduleUrl);
      } catch (error) {
        failures += 1;
        lines.push(`FAIL ${testCase.name}: ${error instanceof Error ? error.message : String(error)}`);
        continue;
      }

      const hzOk = Math.abs(result.hz - testCase.expectHz) <= HZ_TOLERANCE;
      const secondsOk = Math.abs(result.seconds - testCase.expectSeconds) <= SECONDS_TOLERANCE;
      const passed = hzOk && secondsOk && result.peak > 0.01;
      if (!passed) failures += 1;

      lines.push(
        `${passed ? "PASS" : "FAIL"} ${testCase.name}`,
        `     ${testCase.about}`,
        `     pitch    ${result.hz.toFixed(1)} Hz (expected ${testCase.expectHz.toFixed(1)} ± ${HZ_TOLERANCE})`,
        `     length   ${result.seconds.toFixed(3)} s (expected ${testCase.expectSeconds.toFixed(3)} ± ${SECONDS_TOLERANCE})`,
        `     peak     ${result.peak.toFixed(3)}`,
        "",
      );
    }
  } finally {
    URL.revokeObjectURL(moduleUrl);
  }

  lines.push(failures === 0 ? `RESULT all ${CASES.length} cases passed` : `RESULT ${failures} case(s) failed`);
  if (out) {
    out.textContent = lines.join("\n");
    out.className = failures === 0 ? "pass" : "fail";
  }
  document.title = failures === 0 ? "zuno-dsp-ok" : "zuno-dsp-failed";

  // The results go to the app's log as well, so a headless run can be read from the
  // shell rather than from a screenshot.
  await report(lines.join("\n"), failures === 0 ? "info" : "error");
}

/** Writes the results into the app's log, when a companion server is running. */
async function report(text: string, level: string): Promise<void> {
  try {
    await fetch("/__zuno/ipc", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ cmd: "frontend_log", args: { level, context: "audio dsp test", payload: text } }),
    });
  } catch {
    // No companion server: the page itself still shows the results.
  }
}

void main().catch(async (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  const out = document.getElementById("out") as HTMLPreElement | null;
  if (out) {
    out.textContent = `RESULT the test could not run: ${message}`;
    out.className = "fail";
  }
  document.title = "zuno-dsp-failed";
  await report(`RESULT the test could not run: ${message}`, "error");
});
