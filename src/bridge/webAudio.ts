/**
 * The Web Audio engine: the browser's answer to the Rust native audio engine.
 *
 * The desktop build decodes with symphonia, plays through cpal and time-stretches with a
 * hand-rolled WSOLA. A browser has none of those, but it has Web Audio, which is enough for
 * the same chain:
 *
 * ```text
 * AudioBufferSourceNode -> AudioWorkletNode -> GainNode -> EQ -> limiter -> master -> output
 *        (speed)             (WSOLA + resample)   (fader)
 * ```
 *
 * The worklet is a port of `src-tauri/src/keylock.rs`: it consumes the recording faster
 * than it emits, which is what keeps the pitch still while the tempo moves. The equaliser
 * is `BiquadFilterNode` peaking filters at the same ISO octave centres the Rust build uses,
 * and the limiter the Rust build puts after them is `DynamicsCompressorNode`.
 *
 * ## How the speed is split
 *
 * The Rust engine has two stages: a WSOLA that changes the tempo without touching the
 * pitch, and rodio's speed stage, which resamples and so moves the pitch with the speed.
 * `apply_speed` decides what goes where, and the deck's *chain speed* — track seconds per
 * output second — is the product of the two.
 *
 * A browser cannot copy that split directly, because an `AudioBufferSourceNode` only ever
 * delivers one frame per output frame: the source node is where the speed has to live, and
 * the worklet is left to put the pitch back. So:
 *
 * ```text
 * source playbackRate = chain speed      (track frames consumed per output frame)
 * worklet stretch    = control tempo     (the WSOLA's share of the tempo)
 * worklet resample   = 1 / control tempo (the pitch the source node introduced, undone)
 * ```
 *
 * `stretch * resample` is exactly 1, which is what keeps the worklet's input balanced — one
 * frame in, one frame out — and the two together give the Rust engine's speed and pitch:
 * the source's rate is the chain speed, and the final pitch is `chain speed / control tempo`,
 * which is rodio's `sink_speed`.
 *
 * The two decks, the crossfade and the beat-matched tempo faders are the same shape as
 * `src-tauri/src/audio.rs`, so the frontend's DJ Mode does not know it is talking to a
 * browser instead of a Rust process.
 */

import workletSource from "./dsp/wsolaWorklet.js?raw";
import { detectKey } from "./dsp/keydetect";
import { detectTempo } from "./dsp/tempo";
import { emit } from "./event";
import { SERVER_ACCESS_KEY } from "./serverOrigin";
import { framesPerChunk as framesPerChunkFor, measureWarmth } from "./waveform";
import type { RustAudioSource } from "../datasource/types";

// ---------------------------------------------------------------------------
// Engine constants — the same limits the Rust engine uses
// ---------------------------------------------------------------------------

/** The slowest and fastest a deck may play, whatever the rate and tempo multiply to. */
const MIN_SPEED = 0.25;
const MAX_SPEED = 4;

/** How far a deck's tempo fader may move the speed either way. */
const MIN_TEMPO = 0.5;
const MAX_TEMPO = 2;

/** The tempo range inside which keylock time-stretches instead of resampling. */
const KEYLOCK_MIN_TEMPO = 0.1;
const KEYLOCK_MAX_TEMPO = 1.9;

/** How far a deck's key shift may move the pitch, in semitones. */
const MIN_KEY_SHIFT = -12;
const MAX_KEY_SHIFT = 12;

/** Bounds for the tempo handed to the WSOLA stage. */
const MIN_CONTROL_TEMPO = 0.05;
const MAX_CONTROL_TEMPO = 20;

/** The browser's own `playbackRate` limits. */
const MIN_SOURCE_RATE = 0.0625;
const MAX_SOURCE_RATE = 16;

/** The equaliser's band centres — ISO octaves, the familiar ten sliders. */
const BAND_HZ = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
/** Q for one-octave bands. */
const BAND_Q = 1.4142136;

/** How often the position is reported, matching the Rust engine's tick. */
const POSITION_TICK_MS = 250;

/**
 * How long the WSOLA worklet may take to load before the decks give up on it.
 *
 * A browser that never settles `addModule` — an old Chrome, or one whose audio thread is
 * wedged — would otherwise leave every play hanging on the promise, the track stuck on
 * "loading" and no sound at all. The deadline turns that into a degraded deck: the tempo
 * fader rides the pitch like a turntable, but the music plays.
 */
const WORKLET_LOAD_TIMEOUT_MS = 3000;

/** How many decoded tracks are kept around, so DJ Mode does not decode the same one twice. */
const BUFFER_CACHE_LIMIT = 3;

/**
 * How much decoded audio is kept around, in bytes.
 *
 * The count alone is not a bound worth anything: a decoded track is four bytes per sample
 * per channel, so a ten-minute stereo song at 48 kHz is about a quarter of a gigabyte.
 * Three of those is most of a renderer's memory, and a renderer that runs out is a renderer
 * that goes away — taking the app with it.
 *
 * The bytes are what actually cost something, so they are what the limit counts. A short
 * track is a few megabytes and several of them fit comfortably; a long one is kept on its
 * own.
 */
const BUFFER_CACHE_BYTES_LIMIT = 320 * 1024 * 1024;

// ---------------------------------------------------------------------------
// The decks
// ---------------------------------------------------------------------------

type DeckName = "active" | "standby";

type Deck = {
  readonly name: DeckName;
  trackId: string | null;
  buffer: AudioBuffer | null;
  source: AudioBufferSourceNode | null;
  worklet: AudioWorkletNode | null;
  gain: GainNode;
  filters: BiquadFilterNode[];
  preamp: GainNode;
  playing: boolean;
  /** The deck's own fader, before the master volume. */
  volume: number;
  tempo: number;
  keylock: boolean;
  keyShift: number;
  durationSec: number;
  /** Where the running source started in the buffer. */
  offsetSec: number;
  /** The source's playback rate — the deck's chain speed. */
  sourceRate: number;
  /**
   * The position anchor, so a rate change does not move the reported position.
   *
   * `frames` is the context's clock when the anchor was taken, `contentSec` the track
   * position then, and `rate` the source's playback rate that has been in force since.
   */
  anchor: { frames: number; contentSec: number; rate: number };
  /** True once the track has run out. */
  ended: boolean;
  /** False when the WSOLA stage could not be loaded and the deck runs without it. */
  hasWorklet: boolean;
};

let context: AudioContext | null = null;
let masterGain: GainNode | null = null;
let workletReady: Promise<boolean> | null = null;
/** Whether the WSOLA worklet is loaded and usable. */
let workletAvailable = false;
let activeDeck: Deck | null = null;
let standbyDeck: Deck | null = null;
let masterVolume = 1;
let masterMuted = false;
let globalRate = 1;
let positionTimer: ReturnType<typeof setInterval> | null = null;
/** The crossfade in progress, if any. */
let fade: {
  outgoing: Deck;
  incoming: Deck;
  outgoingFrom: number;
  incomingFrom: number;
  startedAt: number;
  durationMs: number;
} | null = null;

/** Decoded tracks, by id. DJ Mode asks for the same track's waveform twice. */
const bufferCache = new Map<string, AudioBuffer>();

/** How much decoded audio the cache is holding, in bytes. */
let cachedBytes = 0;

/**
 * The decodes in flight.
 *
 * The media server holds the bytes a decode reads, and the app releases that server's
 * bodies as soon as the audio engine takes over — which would drop the bytes under a
 * decode that is still running. The release waits for these instead.
 */
const pendingDecodes = new Set<Promise<unknown>>();

/** Resolves once no decode is in flight. */
export function whenDecodesIdle(): Promise<void> {
  if (pendingDecodes.size === 0) return Promise.resolve();
  return Promise.all([...pendingDecodes]).then(() => undefined);
}

// ---------------------------------------------------------------------------
// The audio context
// ---------------------------------------------------------------------------

function audioContext(): AudioContext {
  if (context) return context;
  const AudioContextCtor = window.AudioContext
    ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioContextCtor) throw new Error("This browser has no Web Audio support.");
  context = new AudioContextCtor();

  masterGain = context.createGain();
  masterGain.gain.value = masterMuted ? 0 : masterVolume;
  masterGain.connect(context.destination);

  activeDeck = createDeck("active");
  standbyDeck = createDeck("standby");
  return context;
}

function createDeck(name: DeckName): Deck {
  const ctx = audioContext();
  const gain = ctx.createGain();
  gain.gain.value = 0;

  const filters: BiquadFilterNode[] = [];
  let tail: AudioNode = gain;
  for (const hz of BAND_HZ) {
    const filter = ctx.createBiquadFilter();
    filter.type = "peaking";
    filter.frequency.value = hz;
    filter.Q.value = BAND_Q;
    filter.gain.value = 0;
    tail.connect(filter);
    tail = filter;
  }

  const preamp = ctx.createGain();
  preamp.gain.value = 1;
  tail.connect(preamp);

  // The limiter the Rust build puts after the equaliser. Ten bands boosted 12 dB is far
  // more headroom than a normalised track has, and without it the sum clips into
  // distortion that sounds like a broken decoder.
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -1;
  limiter.knee.value = 0;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.003;
  limiter.release.value = 0.1;
  preamp.connect(limiter);
  limiter.connect(masterGain!);

  return {
    name,
    trackId: null,
    buffer: null,
    source: null,
    worklet: null,
    gain,
    filters,
    preamp,
    playing: false,
    volume: 1,
    tempo: 1,
    keylock: false,
    keyShift: 0,
    durationSec: 0,
    offsetSec: 0,
    sourceRate: 1,
    anchor: { frames: 0, contentSec: 0, rate: 1 },
    ended: false,
    hasWorklet: true,
  };
}

/** Resolves with the promise, or rejects once the deadline passes. */
function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timed out")), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * Loads the WSOLA worklet into the context, once.
 *
 * Resolves with whether the worklet is usable. The load is given a deadline rather than
 * awaited forever: a browser that never settles `addModule` would otherwise leave every
 * play hanging, with the track stuck on "loading" and no sound at all. When the deadline
 * passes the decks play without the WSOLA stage — the tempo fader then rides the pitch
 * like a turntable, which is a smaller loss than no music at all.
 *
 * A load that finishes after the deadline is not thrown away: the flag flips and the next
 * start uses the worklet.
 */
function ensureWorklet(ctx: AudioContext): Promise<boolean> {
  if (!workletReady) {
    workletReady = (async () => {
      try {
        const blob = new Blob([workletSource], { type: "application/javascript" });
        const url = URL.createObjectURL(blob);
        const loaded = ctx.audioWorklet.addModule(url);
        // The blob URL is released only once the load has settled: revoking it while the
        // module is still being fetched would cancel the fetch.
        void loaded.then(
          () => {
            URL.revokeObjectURL(url);
            workletAvailable = true;
          },
          () => URL.revokeObjectURL(url),
        );
        await withDeadline(loaded, WORKLET_LOAD_TIMEOUT_MS);
        workletAvailable = true;
      } catch {
        workletAvailable = false;
      }

      if (!workletAvailable) {
        const message =
          "This browser did not load the time-stretching worklet, so the tempo fader moves the pitch like a turntable.";
        void emit("native-audio-warning", { code: "worklet-unavailable", message });
        void invokeServer("frontend_log", { level: "warn", context: "webAudio", payload: message });
      }
      return workletAvailable;
    })();
  }
  return workletReady;
}

/**
 * Starts the audio context, when the browser lets it.
 *
 * A context created without a user gesture stays suspended under Chrome's autoplay
 * policy, and `resume()` then waits for a gesture rather than failing. Awaiting it
 * would hang the play forever, so it is asked for and not waited on: the source is
 * scheduled either way, and the gesture listener starts the context the moment the
 * user touches the page.
 */
const GESTURE_EVENTS = ["pointerdown", "keydown", "touchstart"] as const;

function ensureContextRunning(ctx: AudioContext): void {
  if (ctx.state === "closed") return;

  const resume = () => {
    void ctx.resume().then(
      () => {
        for (const event of GESTURE_EVENTS) window.removeEventListener(event, resume);
      },
      () => {
        // Still blocked; the next gesture tries again.
      },
    );
  };

  resume();
  for (const event of GESTURE_EVENTS) {
    window.addEventListener(event, resume, { passive: true });
  }
}

// ---------------------------------------------------------------------------
// The speed chain
// ---------------------------------------------------------------------------

type Chain = {
  /** The WSOLA stage's tempo: source frames read per output frame. */
  controlTempo: number;
  /** rodio's speed stage: the pitch the resampler moves the signal by. */
  sinkSpeed: number;
  /** The deck's chain speed — track seconds per output second. */
  chainSpeed: number;
  /** The source node's playback rate. */
  sourceRate: number;
  /** The worklet's resampler factor: the reciprocal of the control tempo. */
  resample: number;
};

/**
 * Works out how a deck's tempo, keylock and key shift become a chain speed.
 *
 * This is `apply_speed` in `src-tauri/src/audio.rs`, and the reasoning behind it is the
 * same: the key shift moves the pitch by `2^(shift/12)` and *never* the tempo, so the
 * WSOLA stage takes the reciprocal of the pitch as its tempo and the resampler takes the
 * pitch itself. Keylock then decides only whether the *fader* holds the pitch: on, the
 * fader is the WSOLA tempo (pitch stays put); off, it rides the resampler and the pitch
 * moves with the speed, like a turntable.
 */
function computeChain(deck: Deck, rate: number): Chain {
  const pitch = Math.pow(2, deck.keyShift / 12);
  const canStretch = (tempo: number) => tempo >= KEYLOCK_MIN_TEMPO && tempo <= KEYLOCK_MAX_TEMPO;

  let controlTempo: number;
  let sinkSpeed: number;
  if (deck.keylock && canStretch(deck.tempo / pitch)) {
    // Fader on the WSOLA stage, key shift split across both stages: pitch-only.
    controlTempo = deck.tempo / pitch;
    sinkSpeed = rate * pitch;
  } else if (canStretch(1 / pitch)) {
    // Fader on the resampler (keylock off), key shift compensated by the WSOLA stage:
    // still pitch-only, so the key never moves the tempo.
    controlTempo = 1 / pitch;
    sinkSpeed = rate * deck.tempo * pitch;
  } else {
    controlTempo = 1;
    sinkSpeed = rate * deck.tempo * pitch;
  }

  controlTempo = Math.min(Math.max(controlTempo, MIN_CONTROL_TEMPO), MAX_CONTROL_TEMPO);
  sinkSpeed = Math.min(Math.max(sinkSpeed, MIN_SPEED), MAX_SPEED);

  // Track seconds per output second, the product of the two stages.
  const chainSpeed = sinkSpeed * controlTempo;
  const sourceRate = Math.min(Math.max(chainSpeed, MIN_SOURCE_RATE), MAX_SOURCE_RATE);

  // The source node carries the chain speed, so the worklet has to take back exactly the
  // pitch that rate introduced: `resample * controlTempo` undoes `sourceRate`'s share of
  // the pitch, and `stretch * resample == 1` keeps the worklet's input balanced.
  const resample = 1 / controlTempo;

  return { controlTempo, sinkSpeed, chainSpeed, sourceRate, resample };
}

/** Re-applies a deck's chain after a fader moved. */
function applySpeed(deck: Deck): void {
  const ctx = audioContext();
  const chain = computeChain(deck, globalRate);
  const now = ctx.currentTime;

  // The position is anchored to the rate that was in force when the anchor was taken, so
  // moving a fader does not make the progress bar jump.
  const contentSec = deckPosition(deck);
  deck.anchor = {
    frames: clockFrames(ctx),
    contentSec,
    rate: chain.sourceRate,
  };
  deck.sourceRate = chain.sourceRate;

  if (deck.source) deck.source.playbackRate.setTargetAtTime(chain.sourceRate, now, 0.02);

  const worklet = deck.worklet;
  if (worklet) {
    const stretch = worklet.parameters.get("stretch");
    const resample = worklet.parameters.get("resample");
    stretch?.setTargetAtTime(chain.controlTempo, now, 0.02);
    resample?.setTargetAtTime(chain.resample, now, 0.02);
  }
}

// ---------------------------------------------------------------------------
// Position
// ---------------------------------------------------------------------------

/**
 * The audio context's clock, in frames.
 *
 * This is the deck's clock rather than the worklet's own frame count: the context pulls
 * every connected node once per quantum, so its clock is smooth and exact, and it keeps
 * working when the WSOLA stage could not be loaded at all.
 */
function clockFrames(ctx: AudioContext): number {
  return ctx.currentTime * ctx.sampleRate;
}

/** Where the deck is in its track, in seconds. */
function deckPosition(deck: Deck): number {
  const ctx = audioContext();
  const delta = clockFrames(ctx) - deck.anchor.frames;
  return deck.anchor.contentSec + (delta * deck.anchor.rate) / ctx.sampleRate;
}

/** Emits the position event for whichever deck is playing. */
function reportPosition(): void {
  const deck = activeDeck;
  if (!deck?.trackId || !deck.playing) return;
  void emit("native-audio-position", {
    trackId: deck.trackId,
    positionSec: deckPosition(deck),
    durationSec: deck.durationSec,
  });
}

function ensurePositionTimer(): void {
  if (positionTimer !== null) return;
  positionTimer = setInterval(() => {
    advanceFade();
    reportPosition();
  }, POSITION_TICK_MS);
}

// ---------------------------------------------------------------------------
// The crossfade
// ---------------------------------------------------------------------------

/**
 * Advances the crossfade one step.
 *
 * Equal-power rather than linear: two linear ramps crossing at half volume sum to an
 * audible dip in the middle, because loudness is not proportional to amplitude; the
 * sine/cosine pair holds the perceived level constant across the transition.
 */
function advanceFade(): void {
  if (!fade) return;
  const progress = Math.min(1, (performance.now() - fade.startedAt) / Math.max(1, fade.durationMs));
  const angle = progress * (Math.PI / 2);
  const now = audioContext().currentTime;
  fade.outgoing.gain.gain.setTargetAtTime(fade.outgoingFrom * Math.cos(angle), now, 0.01);
  fade.incoming.gain.gain.setTargetAtTime(
    fade.incomingFrom + (1 - fade.incomingFrom) * Math.sin(angle),
    now,
    0.01,
  );
  if (progress < 1) return;

  const outgoing = fade.outgoing;
  const incoming = fade.incoming;
  fade = null;
  clearDeck(outgoing);
  incoming.gain.gain.setTargetAtTime(1, audioContext().currentTime, 0.01);
}

/** Cancels a running crossfade, leaving the incoming deck at full level. */
function cancelFade(): void {
  if (!fade) return;
  const incoming = fade.incoming;
  fade = null;
  incoming.gain.gain.setTargetAtTime(1, audioContext().currentTime, 0.01);
}

// ---------------------------------------------------------------------------
// Decoding
// ---------------------------------------------------------------------------

/**
 * Fetches a track's bytes and decodes them.
 *
 * A signed googlevideo URL cannot be fetched by the browser — googlevideo sends no CORS
 * headers, and the signature covers the IP the URL was minted for — so the companion
 * server downloads it and publishes it on its own origin, which the page can read.
 */
async function fetchBytes(url: string): Promise<ArrayBuffer> {
  /*
   * The key goes only on a request to the server.
   *
   * A local file comes back as a `blob:` URL, which belongs to the page itself and has
   * no key to give.
   */
  const isServerRequest = url.startsWith("http://") || url.startsWith("https://");
  const response = await fetch(url, {
    // A server on the internet asks for a key. A server on this machine does not, and
    // ignores the header if it is sent.
    ...(SERVER_ACCESS_KEY && isServerRequest
      ? { headers: { "x-zuno-key": SERVER_ACCESS_KEY } }
      : {}),
  });
  if (!response.ok) {
    throw new Error(`The audio download failed (HTTP ${response.status}).`);
  }
  return response.arrayBuffer();
}

/** Resolves a source into a URL the browser can read, through the server where needed. */
async function resolveSourceUrl(source: RustAudioSource, trackId: string): Promise<string> {
  switch (source.kind) {
    case "stream": {
      const published = await invokeServer<{ url: string }>("fetch_audio_source", {
        url: source.url,
        trackId,
        mimeType: source.mimeType,
        cookie: source.cookie,
      });
      return published.url;
    }
    case "media":
      return source.url;
    case "offline": {
      const published = await invokeServer<{ url: string }>("offline_audio_source", {
        trackId: source.trackId,
        mimeType: source.mimeType,
      });
      return published.url;
    }
    case "file": {
      const local = await invokeServer<{ bodyBase64: string; mimeType: string }>("local_audio_read", {
        path: source.path,
      });
      const binary = atob(local.bodyBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      return URL.createObjectURL(new Blob([bytes], { type: local.mimeType }));
    }
    default:
      throw new Error("That track has no playable source.");
  }
}

/** Calls a command on the companion server. Imported lazily to avoid a cycle. */
async function invokeServer<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  const { invokeServer: call } = await import("./core");
  return call<T>(cmd, args);
}

/** Decodes a source into an `AudioBuffer`, using the cache when it already has it. */
async function decodeSource(source: RustAudioSource, trackId: string): Promise<AudioBuffer> {
  const cached = bufferCache.get(trackId);
  if (cached) return cached;

  const pending = (async () => {
    const ctx = audioContext();
    const url = await resolveSourceUrl(source, trackId);
    try {
      const bytes = await fetchBytes(url);
      const buffer = await ctx.decodeAudioData(bytes);
      rememberBuffer(trackId, buffer);
      return buffer;
    } finally {
      if (url.startsWith("blob:")) URL.revokeObjectURL(url);
    }
  })();

  pendingDecodes.add(pending);
  try {
    return await pending;
  } finally {
    pendingDecodes.delete(pending);
  }
}

/** The decoded audio a buffer occupies, in bytes. */
function bufferBytes(buffer: AudioBuffer): number {
  return buffer.length * buffer.numberOfChannels * 4;
}

/**
 * The tracks a deck is holding.
 *
 * A deck keeps its own reference to its buffer, so dropping one from the cache does not
 * stop the music — but it does mean the track has to be decoded again to be played a
 * second time, and that is a quarter of a gigabyte and a few seconds of work. So the
 * tracks that are loaded are the last ones to go.
 */
function deckTrackIds(): Set<string> {
  const ids = new Set<string>();
  if (activeDeck?.trackId) ids.add(activeDeck.trackId);
  if (standbyDeck?.trackId) ids.add(standbyDeck.trackId);
  return ids;
}

/**
 * Drops the oldest cached track that nothing is holding.
 *
 * The track being loaded is protected as well: it is on its way into a deck, and it is
 * the very thing that was just decoded.
 *
 * Returns whether anything was dropped.
 */
function evictOldestUnprotected(alsoProtect: string | null): boolean {
  const protectedIds = deckTrackIds();
  if (alsoProtect) protectedIds.add(alsoProtect);
  for (const id of bufferCache.keys()) {
    if (protectedIds.has(id)) continue;
    const evicted = bufferCache.get(id);
    bufferCache.delete(id);
    if (evicted) cachedBytes -= bufferBytes(evicted);
    return true;
  }
  return false;
}

/**
 * Keeps a decoded track, and drops the ones that have to go.
 *
 * Two limits, because they answer different questions: the count says how many tracks are
 * worth keeping around, and the bytes say how much memory that is allowed to cost. A
 * buffer that is on its own too big to keep with anything else is still kept — it is the
 * one being played, and dropping it would mean decoding it again.
 */
function rememberBuffer(trackId: string, buffer: AudioBuffer): void {
  const previous = bufferCache.get(trackId);
  // Set again after a delete, so a track that has just been decoded counts as the
  // newest one rather than keeping the place it had the first time round.
  bufferCache.delete(trackId);
  bufferCache.set(trackId, buffer);
  if (previous) cachedBytes -= bufferBytes(previous);
  cachedBytes += bufferBytes(buffer);

  while (bufferCache.size > BUFFER_CACHE_LIMIT) {
    if (!evictOldestUnprotected(trackId)) break;
  }

  while (cachedBytes > BUFFER_CACHE_BYTES_LIMIT) {
    if (!evictOldestUnprotected(trackId)) break;
  }
}

// ---------------------------------------------------------------------------
// Starting and stopping a deck
// ---------------------------------------------------------------------------

/** Stops a deck's source and disconnects its worklet. */
function stopSource(deck: Deck): void {
  const source = deck.source;
  const worklet = deck.worklet;
  deck.source = null;
  deck.worklet = null;
  deck.playing = false;

  if (source) {
    try {
      source.onended = null;
      source.stop();
    } catch {
      // Already stopped.
    }
    source.disconnect();
  }
  if (worklet) {
    worklet.port.onmessage = null;
    worklet.disconnect();
  }
}

/** Empties a deck entirely: no track, no source, no buffer. */
function clearDeck(deck: Deck): void {
  stopSource(deck);
  deck.trackId = null;
  deck.buffer = null;
  deck.durationSec = 0;
  deck.ended = false;
  deck.anchor = { frames: 0, contentSec: 0, rate: deck.sourceRate };
  deck.gain.gain.value = 0;
}

/**
 * Starts a deck's source at an offset.
 *
 * A fresh source and a fresh worklet per start: the worklet holds the overlap-add state
 * for the position it was at, and a seek has to throw that away rather than blend the
 * old position into the new one.
 *
 * When the WSOLA stage could not be loaded the source goes straight to the deck's gain.
 * The timing is then still right — the source carries the chain speed either way — but the
 * pitch rides it, so keylock cannot hold the pitch and the key shift cannot be applied on
 * its own.
 */
async function startDeck(deck: Deck, offsetSec: number): Promise<void> {
  const buffer = deck.buffer;
  if (!buffer) return;

  const ctx = audioContext();
  ensureContextRunning(ctx);
  const hasWorklet = await ensureWorklet(ctx);

  stopSource(deck);

  const chain = computeChain(deck, globalRate);
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.playbackRate.value = chain.sourceRate;

  let worklet: AudioWorkletNode | null = null;
  if (hasWorklet) {
    worklet = new AudioWorkletNode(ctx, "zuno-deck", {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
    });

    const stretch = worklet.parameters.get("stretch");
    const resample = worklet.parameters.get("resample");
    stretch?.setValueAtTime(chain.controlTempo, ctx.currentTime);
    resample?.setValueAtTime(chain.resample, ctx.currentTime);

    worklet.port.onmessage = (event) => {
      const message = event.data as { type?: string; frames?: number } | undefined;
      if (!message) return;
      if (message.type === "drained") {
        deck.ended = true;
        deck.playing = false;
        if (deck.name === "active" && deck.trackId) {
          void emit("native-audio-ended", { trackId: deck.trackId });
        } else if (deck.name === "standby" && deck.trackId) {
          void emit("native-audio-standby-ended", {
            trackId: deck.trackId,
            positionSec: deckPosition(deck),
            durationSec: deck.durationSec,
          });
        }
      }
    };

    source.connect(worklet);
    worklet.connect(deck.gain);
  } else {
    source.connect(deck.gain);
  }

  deck.source = source;
  deck.worklet = worklet;
  deck.hasWorklet = hasWorklet;
  deck.offsetSec = offsetSec;
  deck.sourceRate = chain.sourceRate;
  deck.anchor = { frames: clockFrames(ctx), contentSec: offsetSec, rate: chain.sourceRate };
  deck.ended = false;
  deck.playing = true;

  source.onended = () => {
    if (!worklet) {
      // Without the WSOLA stage there is no tail to flush: the source running out is the
      // end of the track.
      deck.ended = true;
      deck.playing = false;
      if (deck.name === "active" && deck.trackId) {
        void emit("native-audio-ended", { trackId: deck.trackId });
      } else if (deck.name === "standby" && deck.trackId) {
        void emit("native-audio-standby-ended", {
          trackId: deck.trackId,
          positionSec: deckPosition(deck),
          durationSec: deck.durationSec,
        });
      }
      return;
    }
    // The source has run out. The worklet still has a tail to flush, and it says so.
    worklet.port.postMessage({ type: "ended" });
  };

  source.start(0, Math.min(Math.max(0, offsetSec), Math.max(0, buffer.duration - 0.01)));
  ensurePositionTimer();
}

// ---------------------------------------------------------------------------
// The commands
// ---------------------------------------------------------------------------

export async function nativeAudioLoad(
  trackId: string,
  source: RustAudioSource,
  fallbackDurationSec: number,
  standby: boolean,
): Promise<number> {
  const deck = standby ? standbyDeck : activeDeck;
  if (!deck) throw new Error("The audio engine is not ready.");

  const buffer = await decodeSource(source, trackId);
  if (!standby) cancelFade();
  stopSource(deck);
  deck.trackId = trackId;
  deck.buffer = buffer;
  deck.durationSec = buffer.duration || fallbackDurationSec || 0;
  deck.ended = false;
  deck.anchor = { frames: 0, contentSec: 0, rate: deck.sourceRate };
  // A freshly loaded track starts at its own speed and unshifted; the frontend re-sends
  // the fader and the new track's own key shift.
  deck.tempo = 1;
  deck.keyShift = 0;
  // The standby is silent until a transition ramps it up. A deck that inherited the
  // output level would be audible the instant it was started.
  deck.gain.gain.value = standby ? 0 : 1;
  deck.volume = standby ? 0 : 1;
  applySpeed(deck);
  return deck.durationSec;
}

export async function nativeAudioPlay(): Promise<void> {
  const deck = activeDeck;
  if (!deck?.trackId) return;
  // A crossfade already started this deck and owns its volume; writing full volume here
  // would jump the ramp to its end for the rest of the fade window.
  if (!fade) deck.gain.gain.setTargetAtTime(1, audioContext().currentTime, 0.01);
  if (deck.playing) return;
  await startDeck(deck, deck.offsetSec);
}

export async function nativeAudioPause(): Promise<void> {
  const deck = activeDeck;
  if (!deck) return;
  deck.offsetSec = deckPosition(deck);
  stopSource(deck);
}

export async function nativeAudioStop(): Promise<void> {
  fade = null;
  if (activeDeck) clearDeck(activeDeck);
  if (standbyDeck) clearDeck(standbyDeck);
}

export async function nativeAudioSeek(positionSec: number): Promise<void> {
  const deck = activeDeck;
  if (!deck?.trackId || !deck.buffer) return;
  const target = Math.max(0, positionSec);
  deck.offsetSec = target;
  if (!deck.playing) {
    deck.anchor = { frames: 0, contentSec: target, rate: deck.sourceRate };
    return;
  }
  await startDeck(deck, target);
}

export async function nativeAudioSetVolume(volume: number, muted: boolean): Promise<void> {
  masterVolume = Math.min(Math.max(volume, 0), 1);
  masterMuted = muted;
  if (masterGain) {
    masterGain.gain.setTargetAtTime(masterMuted ? 0 : masterVolume, audioContext().currentTime, 0.01);
  }
}

export async function nativeAudioSetRate(rate: number): Promise<void> {
  globalRate = Math.min(Math.max(rate, MIN_SPEED), MAX_SPEED);
  for (const deck of [activeDeck, standbyDeck]) {
    if (deck) applySpeed(deck);
  }
}

export async function nativeAudioTransition(trackId: string, fadeMs: number): Promise<boolean> {
  const active = activeDeck;
  const standby = standbyDeck;
  if (!active || !standby) return false;
  if (standby.trackId !== trackId || !standby.buffer) return false;

  cancelFade();
  const outgoingFrom = Math.min(active.gain.gain.value, 1);
  const incomingFrom = Math.min(standby.gain.gain.value, 1);

  standby.gain.gain.setValueAtTime(fadeMs > 0 ? incomingFrom : 1, audioContext().currentTime);
  applySpeed(standby);
  await startDeck(standby, standby.offsetSec);

  // The roles swap: the incoming deck becomes the active one.
  activeDeck = standby;
  standbyDeck = active;

  if (fadeMs > 0) {
    fade = {
      outgoing: standbyDeck,
      incoming: activeDeck,
      outgoingFrom,
      incomingFrom,
      startedAt: performance.now(),
      durationMs: fadeMs,
    };
  } else {
    clearDeck(standbyDeck);
  }
  return true;
}

export async function nativeAudioPlayStandby(trackId: string, volume: number): Promise<boolean> {
  const deck = standbyDeck;
  if (!deck || deck.trackId !== trackId || !deck.buffer) return false;
  cancelFade();
  applySpeed(deck);
  await startDeck(deck, deck.offsetSec);
  deck.volume = Math.min(Math.max(volume, 0), 1);
  deck.gain.gain.setTargetAtTime(deck.volume, audioContext().currentTime, 0.01);
  return true;
}

export async function nativeAudioPauseStandby(trackId: string): Promise<boolean> {
  const deck = standbyDeck;
  if (!deck || deck.trackId !== trackId) return false;
  deck.offsetSec = deckPosition(deck);
  stopSource(deck);
  return true;
}

export async function nativeAudioSeekStandby(trackId: string, seconds: number): Promise<boolean> {
  const deck = standbyDeck;
  if (!deck || deck.trackId !== trackId || !deck.buffer) return false;
  deck.offsetSec = Math.max(0, seconds);
  if (!deck.playing) {
    deck.anchor = { frames: 0, contentSec: deck.offsetSec, rate: deck.sourceRate };
    return true;
  }
  await startDeck(deck, deck.offsetSec);
  return true;
}

export async function nativeAudioSetDeckTempos(activeTempo: number, standbyTempo: number): Promise<void> {
  if (activeDeck) {
    activeDeck.tempo = Math.min(Math.max(activeTempo, MIN_TEMPO), MAX_TEMPO);
    applySpeed(activeDeck);
  }
  if (standbyDeck) {
    standbyDeck.tempo = Math.min(Math.max(standbyTempo, MIN_TEMPO), MAX_TEMPO);
    applySpeed(standbyDeck);
  }
}

export async function nativeAudioSetDeckKeylock(activeKeylock: boolean, standbyKeylock: boolean): Promise<void> {
  if (activeDeck) {
    activeDeck.keylock = activeKeylock;
    applySpeed(activeDeck);
  }
  if (standbyDeck) {
    standbyDeck.keylock = standbyKeylock;
    applySpeed(standbyDeck);
  }
}

export async function nativeAudioSetDeckKeyShift(activeShift: number, standbyShift: number): Promise<void> {
  if (activeDeck) {
    activeDeck.keyShift = Math.min(Math.max(activeShift, MIN_KEY_SHIFT), MAX_KEY_SHIFT);
    applySpeed(activeDeck);
  }
  if (standbyDeck) {
    standbyDeck.keyShift = Math.min(Math.max(standbyShift, MIN_KEY_SHIFT), MAX_KEY_SHIFT);
    applySpeed(standbyDeck);
  }
}

export async function nativeAudioSetDeckVolumes(activeVolume: number, standbyVolume: number): Promise<void> {
  // A running crossfade owns both volumes; writing here would snap the incoming deck to
  // full and leave the outgoing deck playing forever.
  if (fade) return;
  if (activeDeck) {
    activeDeck.volume = Math.min(Math.max(activeVolume, 0), 1);
    activeDeck.gain.gain.setTargetAtTime(activeDeck.volume, audioContext().currentTime, 0.01);
  }
  if (standbyDeck) {
    standbyDeck.volume = Math.min(Math.max(standbyVolume, 0), 1);
    standbyDeck.gain.gain.setTargetAtTime(standbyDeck.volume, audioContext().currentTime, 0.01);
  }
}

export async function nativeAudioHasStandby(trackId: string): Promise<boolean> {
  return standbyDeck?.trackId === trackId;
}

export async function nativeAudioDropStandby(): Promise<void> {
  if (!standbyDeck) return;
  clearDeck(standbyDeck);
}

export async function nativeAudioDropActive(): Promise<void> {
  if (!activeDeck) return;
  cancelFade();
  stopSource(activeDeck);
  activeDeck.trackId = null;
  activeDeck.buffer = null;
  activeDeck.durationSec = 0;
  activeDeck.ended = false;
  activeDeck.gain.gain.value = 0;
}

/**
 * The output devices a browser can see.
 *
 * There is no enumeration API: the browser owns the output device and the user picks it
 * in the OS's own mixer. One "default" entry is the honest answer.
 */
export async function nativeAudioListOutputDevices(): Promise<{ id: string; name: string; isDefault: boolean }[]> {
  return [{ id: "default", name: "System default", isDefault: true }];
}

/**
 * Switching the output device.
 *
 * The browser gives no way to choose one, so this is a no-op rather than a failure — the
 * setting page should not report an error for something the platform cannot do.
 */
export async function nativeAudioSetOutputDevice(_id: string | null): Promise<void> {
  // Nothing to do: the OS owns the output device.
}

export async function nativeAudioSetEqualizer(preampDb: number, bandsDb: number[]): Promise<void> {
  if (bandsDb.length !== BAND_HZ.length) {
    throw new Error(`The equaliser expects ${BAND_HZ.length} bands, got ${bandsDb.length}.`);
  }
  const now = audioContext().currentTime;
  for (const deck of [activeDeck, standbyDeck]) {
    if (!deck) continue;
    deck.preamp.gain.setTargetAtTime(Math.pow(10, preampDb / 20), now, 0.02);
    deck.filters.forEach((filter, index) => {
      filter.gain.setTargetAtTime(bandsDb[index], now, 0.02);
    });
  }
}

// ---------------------------------------------------------------------------
// The analysis
// ---------------------------------------------------------------------------

export type TrackAnalysis = {
  peaks: number[];
  /** Per bucket: how much of that moment is treble rather than bass, 0-255. */
  spectral: number[];
  bpm: number | null;
  bpmConfidence: number;
  firstBeatSec: number;
  durationSec: number;
  key: string | null;
  keyConfidence: number;
};

/**
 * The waveform, tempo and key of a track, from one decode.
 *
 * The peaks are normalised against the track's own loudest peak rather than a fixed
 * ceiling — a quiet, well-mastered track would otherwise draw as a flat, unreadable line
 * next to a loud one.
 */
export async function nativeAudioWaveform(
  trackId: string,
  source: RustAudioSource | null,
  buckets: number,
): Promise<TrackAnalysis> {
  const count = Math.min(Math.max(buckets, 8), 4096);

  let buffer: AudioBuffer | null = null;
  if (source) {
    buffer = await decodeSource(source, trackId);
  } else {
    // A streaming track with no source of its own: read the buffer the deck is already
    // playing, so nothing is downloaded a second time.
    buffer = activeDeck?.trackId === trackId
      ? activeDeck.buffer
      : standbyDeck?.trackId === trackId
        ? standbyDeck.buffer
        : null;
    if (!buffer) {
      const cached = bufferCache.get(trackId);
      if (cached) buffer = cached;
    }
  }
  if (!buffer) throw new Error("That track is not loaded yet.");

  const sampleRate = buffer.sampleRate;
  const frames = buffer.length;
  const channels = buffer.numberOfChannels;

  // The waveform wants the loudest channel (averaging cancels out-of-phase content), but
  // tempo and key want the centred mix, where the kick, snare and chords are.
  const data = Array.from({ length: channels }, (_, index) => buffer!.getChannelData(index));

  /*
   * The chunks are 5 ms long, the same as the Rust engine's.
   *
   * A zoomed-in strip shows the real envelope of a transient rather than a staircase of
   * blocks.
   */
  const framesPerChunk = framesPerChunkFor(sampleRate);
  const chunks: number[] = [];
  let chunkPeak = 0;
  const mono = new Float32Array(frames);
  for (let frame = 0; frame < frames; frame += 1) {
    let framePeak = 0;
    let frameSum = 0;
    for (let channel = 0; channel < channels; channel += 1) {
      const sample = data[channel][frame];
      const magnitude = Math.abs(sample);
      if (magnitude > framePeak) framePeak = magnitude;
      frameSum += sample;
    }
    mono[frame] = frameSum / channels;
    if (framePeak > chunkPeak) chunkPeak = framePeak;
    if ((frame + 1) % framesPerChunk === 0) {
      chunks.push(chunkPeak);
      chunkPeak = 0;
    }
  }
  if (frames % framesPerChunk !== 0) chunks.push(chunkPeak);

  const total = chunks.length;
  const peaks = new Array<number>(count).fill(0);
  if (total > 0) {
    let loudest = 0;
    for (const chunk of chunks) if (chunk > loudest) loudest = chunk;
    loudest = Math.max(loudest, Number.EPSILON);
    for (let bucket = 0; bucket < count; bucket += 1) {
      const from = Math.floor((bucket * total) / count);
      const to = Math.min(Math.max(Math.floor(((bucket + 1) * total) / count), from + 1), total);
      let peak = 0;
      for (let index = from; index < to; index += 1) if (chunks[index] > peak) peak = chunks[index];
      peaks[bucket] = Math.round(Math.min(1, Math.max(0, peak / loudest)) * 255);
    }
  }

  /*
   * The colour of each bucket: the share of that moment's energy that is treble rather
   * than bass. It is measured over the same mono mix the tempo and the key are.
   */
  const spectral = measureWarmth(mono, sampleRate, count);

  const tempo = detectTempo(mono, sampleRate);
  const key = detectKey(mono, sampleRate);

  return {
    peaks,
    spectral,
    bpm: tempo?.bpm ?? null,
    bpmConfidence: tempo?.confidence ?? 0,
    firstBeatSec: tempo?.firstBeatSec ?? 0,
    durationSec: frames / Math.max(1, sampleRate),
    key: key?.camelot ?? null,
    keyConfidence: key?.confidence ?? 0,
  };
}

/** Releases everything — used when the app switches away from this engine. */
export async function nativeAudioRelease(): Promise<void> {
  fade = null;
  if (activeDeck) clearDeck(activeDeck);
  if (standbyDeck) clearDeck(standbyDeck);
  bufferCache.clear();
  cachedBytes = 0;
  if (positionTimer !== null) {
    clearInterval(positionTimer);
    positionTimer = null;
  }
}
