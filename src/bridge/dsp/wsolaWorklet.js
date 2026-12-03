/*
 * The Zuno deck processor: WSOLA time-stretching plus a pitch resampler.
 *
 * This is the browser half of `src-tauri/src/keylock.rs`, with the same shape:
 *
 *   input -> WSOLA -> resampler -> output
 *
 * The WSOLA stage consumes `stretch` input frames for every output frame it produces and
 * emits a fixed-rate stream, so the pitch stays put while the tempo moves. The resampler
 * stage then moves the pitch by reading its input at `resample` frames per output frame.
 *
 * The caller keeps `stretch * resample` at exactly 1, which is what keeps the input FIFO
 * balanced: the source feeds one frame in for every frame the processor takes out. The
 * deck's speed — how fast the track runs — is carried by the source node's own playback
 * rate, so the processor only has to undo the pitch that rate introduced.
 *
 * Plain JavaScript on purpose: an `AudioWorklet` module is loaded by URL rather than
 * imported, so it cannot be a TypeScript module without a build step of its own. It is
 * loaded as text and handed to `addModule` as a blob.
 */

/** Analysis frame length, in samples. 2048 is ~43 ms at 48 kHz. */
const FRAME_LEN = 2048;
/** Synthesis hop: half a frame, so the Hann window sums to 1 at this offset (COLA). */
const HOP = FRAME_LEN / 2;
/** How far the WSOLA search may move the analysis position, in samples. */
const DELTA = FRAME_LEN / 8;
/** How many samples of the overlap region the similarity search compares. */
const CORR_LEN = 256;
/** The search reads every `CORR_STRIDE`-th sample, which is what keeps it affordable. */
const CORR_STRIDE = 2;

/** A periodic Hann window, which sums to exactly 1 with its hop-shifted self. */
function makeWindow(length) {
  const window = new Float32Array(length);
  for (let i = 0; i < length; i += 1) {
    window[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / length));
  }
  return window;
}

/** Catmull-Rom interpolation, for the resampler's fractional read positions. */
function catmullRom(y0, y1, y2, y3, t) {
  const a = 2 * y1;
  const b = y2 - y0;
  const c = 2 * y0 - 5 * y1 + 4 * y2 - y3;
  const d = -y0 + 3 * y1 - 3 * y2 + y3;
  return 0.5 * (a + b * t + c * t * t + d * t * t * t);
}

class DeckProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      {
        name: "stretch",
        defaultValue: 1,
        minValue: 0.01,
        maxValue: 20,
        automationRate: "a-rate",
      },
      {
        name: "resample",
        defaultValue: 1,
        minValue: 0.01,
        maxValue: 20,
        automationRate: "a-rate",
      },
    ];
  }

  constructor() {
    super();

    /** Input FIFO, one Float32Array per channel. */
    this.inCh = [];
    this.inBase = 0;
    this.inLen = 0;

    /** The overlap-add accumulator, one Float32Array per channel. */
    this.acc = [];

    /** Absolute input frame the next analysis frame nominally starts at. */
    this.nextA = 0;

    /** The WSOLA output ring, one Float32Array per channel. */
    this.outCh = [];
    this.outBase = 0;
    this.outLen = 0;

    /** The resampler's read head, in absolute WSOLA-output frames. */
    this.readPos = 0;

    this.stretch = 1;
    this.resample = 1;

    /** True once the first analysis frame has been produced. */
    this.started = false;
    /** True once the source has told us it has nothing left to give. */
    this.inputEnded = false;
    /** True once the tail has been flushed and the drained notice sent. */
    this.drained = false;

    this.channelCount = 0;

    this.window = makeWindow(FRAME_LEN);
    this.search = new Float32Array(2 * DELTA + FRAME_LEN);
    this.reference = new Float32Array(FRAME_LEN);

    this.port.onmessage = (event) => {
      const message = event.data;
      if (!message || typeof message !== "object") return;
      if (message.type === "ended") {
        this.inputEnded = true;
      } else if (message.type === "reset") {
        this.reset();
      }
    };
  }

  /** Throws away every bit of state, so the processor can start from a clean slate. */
  reset() {
    this.inLen = 0;
    this.inBase = 0;
    this.nextA = 0;
    this.outLen = 0;
    this.outBase = 0;
    this.readPos = 0;
    this.started = false;
    this.inputEnded = false;
    this.drained = false;
    for (const accumulator of this.acc) accumulator.fill(0);
  }

  /** One input frame's worth of samples, appended to the FIFO. */
  pushInput(channels, count) {
    for (let c = 0; c < channels.length; c += 1) {
      let buffer = this.inCh[c];
      if (!buffer) {
        buffer = new Float32Array(65536);
        this.inCh[c] = buffer;
      }
      if (this.inLen + count > buffer.length) {
        let size = buffer.length;
        while (size < this.inLen + count) size *= 2;
        const grown = new Float32Array(size);
        grown.set(buffer.subarray(0, this.inLen));
        this.inCh[c] = grown;
        buffer = grown;
      }
      buffer.set(channels[c].subarray(0, count), this.inLen);
    }
    if (channels.length !== this.channelCount) {
      this.channelCount = channels.length;
      this.acc = [];
      for (let c = 0; c < channels.length; c += 1) this.acc.push(new Float32Array(FRAME_LEN));
    }
    this.inLen += count;
  }

  /** One input sample by absolute frame; zero past the end, which fades the tail out. */
  inputSample(frame, channel) {
    const index = frame - this.inBase;
    if (index < 0 || index >= this.inLen) return 0;
    return this.inCh[channel][index];
  }

  /** Drops buffered input the next search can no longer reach. */
  trimInput() {
    const end = this.inBase + this.inLen;
    const keepFrom = Math.min(Math.max(Math.round(this.nextA) - DELTA, this.inBase), end);
    if (keepFrom <= this.inBase) return;
    const drop = keepFrom - this.inBase;
    for (const buffer of this.inCh) {
      buffer.copyWithin(0, drop, this.inLen);
    }
    this.inLen -= drop;
    this.inBase = keepFrom;
  }

  /** Appends the WSOLA output ring's tail and drops what the resampler has passed. */
  pushWsolaOutput(values) {
    const count = values[0].length;
    for (let c = 0; c < this.channelCount; c += 1) {
      let buffer = this.outCh[c];
      if (!buffer) {
        buffer = new Float32Array(FRAME_LEN * 4);
        this.outCh[c] = buffer;
      }
      if (this.outLen + count > buffer.length) {
        let size = buffer.length;
        while (size < this.outLen + count) size *= 2;
        const grown = new Float32Array(size);
        grown.set(buffer.subarray(0, this.outLen));
        this.outCh[c] = grown;
        buffer = grown;
      }
      buffer.set(values[c], this.outLen);
    }
    this.outLen += count;
  }

  /**
   * Produces one WSOLA frame: the search, the overlap-add, then the completed first hop
   * is queued for output. Returns false when there is not enough input yet.
   */
  produceFrame() {
    const tempo = this.stretch;
    const nominal = Math.round(this.nextA);
    const lo = Math.max(0, nominal - DELTA);
    const hi = nominal + DELTA + FRAME_LEN;
    const available = this.inBase + this.inLen;

    // A whole analysis frame is needed before anything can be synthesized from it.
    if (available < nominal + FRAME_LEN) {
      // The input has run out: flush what the accumulator still holds and stop.
      if (this.inputEnded && this.started) {
        const output = [];
        for (let c = 0; c < this.channelCount; c += 1) {
          output.push(this.acc[c].slice());
        }
        this.pushWsolaOutput(output);
        for (const accumulator of this.acc) accumulator.fill(0);
        this.drained = true;
        return true;
      }
      return false;
    }

    // Mono mixdown of the whole search range, so each candidate is a slice of one buffer
    // rather than a fresh allocation per candidate.
    const width = hi - lo;
    const search = this.search;
    for (let j = 0; j < width; j += 1) {
      const frame = lo + j;
      let sum = 0;
      if (frame >= this.inBase && frame < available) {
        const base = frame - this.inBase;
        for (let c = 0; c < this.channelCount; c += 1) sum += this.inCh[c][base];
        sum /= Math.max(1, this.channelCount);
      }
      search[j] = sum;
    }

    // Reference: the output window the new frame will overlap, as mono. The new frame
    // lands one hop into the current window, so candidate sample i is compared with
    // reference sample hop + i — the overlap region.
    const reference = this.reference;
    for (let i = 0; i < FRAME_LEN; i += 1) {
      let sum = 0;
      for (let c = 0; c < this.channelCount; c += 1) sum += this.acc[c][i];
      reference[i] = sum / Math.max(1, this.channelCount);
    }

    let best = DELTA;
    let bestScore = -Infinity;
    if (this.started) {
      let refNorm = 0;
      for (let i = 0; i < CORR_LEN; i += 1) {
        const value = reference[HOP + i];
        refNorm += value * value;
      }
      refNorm = Math.sqrt(refNorm);
      if (refNorm > 1e-9) {
        for (let offset = 0; offset <= 2 * DELTA; offset += 1) {
          let dot = 0;
          let norm = 0;
          for (let i = 0; i < CORR_LEN; i += 1) {
            const value = search[offset + i * CORR_STRIDE];
            dot += value * reference[HOP + i * CORR_STRIDE];
            norm += value * value;
          }
          const score = dot / (Math.sqrt(norm) * refNorm + 1e-12);
          if (score > bestScore) {
            bestScore = score;
            best = offset;
          }
        }
      }
    } else {
      best = 0;
    }

    const start = lo + best;
    // The nominal position advances by exactly hop * tempo per output frame — anchored to
    // the nominal position, not the chosen offset, so the output length is the input
    // length divided by the tempo and the search cannot random-walk the rate.
    this.nextA = nominal + HOP * tempo;

    // Slide the output window by one hop, then overlap-add the chosen frame across it.
    for (let c = 0; c < this.channelCount; c += 1) {
      const accumulator = this.acc[c];
      accumulator.copyWithin(0, HOP, FRAME_LEN);
      accumulator.fill(0, FRAME_LEN - HOP);
      for (let i = 0; i < FRAME_LEN; i += 1) {
        accumulator[i] += this.window[i] * this.inputSample(start + i, c);
      }
    }

    // The first hop is now fully synthesized — no future frame touches it.
    const output = [];
    for (let c = 0; c < this.channelCount; c += 1) {
      output.push(this.acc[c].slice(0, HOP));
    }
    this.pushWsolaOutput(output);

    this.started = true;
    this.trimInput();
    return true;
  }

  /**
   * The passthrough path: `stretch` is 1, so the WSOLA has nothing to do and the input
   * goes straight through to the resampler.
   */
  producePassthrough() {
    const available = this.inBase + this.inLen;
    const wanted = Math.min(HOP, available - this.inBase);
    if (wanted <= 0) {
      if (this.inputEnded) this.drained = true;
      return false;
    }

    const output = [];
    for (let c = 0; c < this.channelCount; c += 1) {
      const slice = new Float32Array(wanted);
      slice.set(this.inCh[c].subarray(0, wanted));
      output.push(slice);
    }
    this.pushWsolaOutput(output);
    this.inLen -= wanted;
    this.inBase += wanted;
    this.nextA = this.inBase;
    return true;
  }

  /** Pulls one output sample from the resampler, or null when there is nothing yet. */
  pullOutput() {
    for (;;) {
      const needed = Math.ceil(this.readPos) + 3;
      if (this.outBase + this.outLen >= needed) break;
      const produced = Math.abs(this.stretch - 1) < 1e-4
        ? this.producePassthrough()
        : this.produceFrame();
      if (!produced) break;
    }

    const index = Math.floor(this.readPos);
    if (index < this.outBase || index + 2 >= this.outBase + this.outLen) return null;

    const fraction = this.readPos - index;
    const values = [];
    for (let c = 0; c < this.channelCount; c += 1) {
      const buffer = this.outCh[c];
      const y0 = buffer[index - 1 - this.outBase] ?? 0;
      const y1 = buffer[index - this.outBase];
      const y2 = buffer[index + 1 - this.outBase];
      const y3 = buffer[index + 2 - this.outBase];
      values.push(catmullRom(y0, y1, y2, y3, fraction));
    }

    this.readPos += this.resample;
    return values;
  }

  process(inputs, outputs, parameters) {
    const output = outputs[0];
    if (!output || output.length === 0) return true;

    const frames = output[0].length;
    const input = inputs[0];
    if (input && input.length > 0) this.pushInput(input, frames);

    const stretch = parameters.stretch;
    const resample = parameters.resample;

    for (let i = 0; i < frames; i += 1) {
      this.stretch = stretch.length > 1 ? stretch[i] : stretch[0];
      this.resample = resample.length > 1 ? resample[i] : resample[0];

      const values = this.pullOutput();
      for (let c = 0; c < output.length; c += 1) {
        output[c][i] = values && c < values.length ? values[c] : 0;
      }
    }

    if (this.drained) {
      this.drained = false;
      this.port.postMessage({ type: "drained" });
    }

    return true;
  }
}

registerProcessor("zuno-deck", DeckProcessor);
