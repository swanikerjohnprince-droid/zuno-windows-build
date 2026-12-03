import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Track } from "../../datasource/types";
import { libraryController, usePlayerSessionSelector, type PlayerControllerActions } from "../../player/playerStore";
import type { PlayerSession } from "../../player/PlayerController";
import { TrackArtwork } from "../components/TrackArtwork";
import { cn } from "@/lib/utils";
import { OUTPUT_RESET_EVENT } from "../settings/audioOutputDevice";
import { STANDBY_ENDED_EVENT, type PositionEvent as StandbyEndedDetail } from "../../player/rustAudio";
import {
  RELIABLE_CONFIDENCE,
  RELIABLE_KEY_CONFIDENCE,
  TEMPO_RANGES,
  formatBpm,
  formatPercent,
  heardBpm,
  keyNoteLabel,
  keyRelationLabel,
  snapPercent,
  bucketRangeFor,
  warmthBand,
} from "./djTempo";
import { useDjTempo, type DeckTempoActions, type DeckTempoView, type WaveformStatus } from "./useDjTempo";
import { Marquee } from "@/components/motion/marquee";
import { Loader } from "@/components/motion/loader";
import { logInternalError } from "../../internal/logging";
import { CheckIcon, PlayIcon, PauseIcon, MusicNoteIcon, ArrowRightIcon, PlaylistAddIcon, TrashIcon } from "@/ui/icons";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { scanLocalAudioPaths } from "../../player/localPlaylists";
import { importDropDataTransfer } from "../dropImport";

/** Bounds for the operator-adjustable "MIX A → B" transition length, in seconds. */
const MIN_TRANSITION_SEC = 1;
const MAX_TRANSITION_SEC = 12;
const DEFAULT_TRANSITION_SEC = 4;

/** How often the on-screen deck positions refresh. Audio timing never depends on this. */
const DECK_CLOCK_MS = 100;

/** Per-deck trim range. 1 is unity gain; this only ever attenuates or boosts around that. */
const MIN_TRIM = 0.5;
const MAX_TRIM = 1.5;

/**
 * The crossfader's constant-power curve, ported from Mixxx's `EngineXfader::getXfadeGains`
 * (src/engine/enginexfader.cpp, GPL-2.0) at its default "transform" of 1.0 — Mixxx exposes that
 * as a "hold time" tuning knob per mixer profile; this fixes it at their default rather than
 * adding a second slider on top of TRANSITION and TRIM.
 *
 * The plain `cos`/`sin` law used before is also constant-power (gain² always sums to 1), but
 * it's a pure trig derivation. Mixxx's is instead the result of measuring against real mixed
 * audio: their source comment says they tested 30-second clips across genres with ReplayGain 2.0
 * analysis and tuned the curve to that, rather than to the trigonometric ideal. The two land in
 * the same place at the ends and at center, and differ in between — Mixxx's cuts each side a
 * little harder approaching center.
 */
function xfadeGains(normalizedAtoB: number): [gainA: number, gainB: number] {
  // Mixxx's own coordinate space is -1 (hard left) .. +1 (hard right); map our 0..1 (A..B) onto it.
  const position = Math.max(0, Math.min(1, normalizedAtoB)) * 2 - 1;
  const powerCalibration = 0.5; // pow(0.5, 1 / transform) with transform = 1.0
  const scaled = position * powerCalibration;
  const left = scaled - powerCalibration;
  const right = scaled + powerCalibration;

  let gainA = right > 0 ? 1 - right : 1;
  let gainB = left < 0 ? 1 - Math.abs(left) : 1;
  gainA = Math.max(0, gainA);
  gainB = Math.max(0, gainB);

  // Pins the pair onto gainA + gainB == 1 before the sqrt step below turns that linear pair
  // into a constant-power one — same order of operations as the source, not simplifiable to
  // "normalize first" without changing the curve's shape near the clipped ends.
  if (gainA > gainB) gainB = 1 - gainA; else gainA = 1 - gainB;
  const norm = Math.sqrt(gainA * gainA + gainB * gainB) || 1;
  return [gainA / norm, gainB / norm];
}

interface DJModeProps {
  session: PlayerSession;
  playerController: PlayerControllerActions;
  onClose: () => void;
}

function ScrollingText({
  children,
  className,
  speed = 15,
}: {
  children: React.ReactNode;
  className?: string;
  speed?: number;
}) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);
  const [overflowing, setOverflowing] = useState(false);

  useEffect(() => {
    const viewport = viewportRef.current;
    const text = textRef.current;
    if (!viewport || !text) return;

    const update = () => setOverflowing(text.scrollWidth > viewport.clientWidth + 1);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(viewport);
    observer.observe(text);
    return () => observer.disconnect();
  }, [children]);

  return (
    <div ref={viewportRef} className={cn("min-w-0 overflow-hidden whitespace-nowrap", className)}>
      <span
        ref={textRef}
        aria-hidden={overflowing}
        className={cn("inline-block whitespace-nowrap", overflowing && "invisible absolute")}
      >
        {children}
      </span>
      {overflowing && (
        // "flex flex-row" goes AFTER className on purpose: twMerge resolves display conflicts
        // in favour of the last class, so a caller passing e.g. "block" would otherwise drop
        // Marquee's own "flex" — the root would become a block and its two duplicated scroll
        // tracks would stack on two lines instead of scrolling side by side on one.
        <Marquee speed={speed} gap="2.5rem" className={cn(className, "flex flex-row")}>
          <span className="whitespace-nowrap">{children}</span>
        </Marquee>
      )}
    </div>
  );
}

function formatTime(seconds: number) {
  const value = Math.max(0, Math.floor(seconds));
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`;
}

/** Width of the vertical waveform strip at the far end of a deck, in CSS pixels. */
const WAVEFORM_WIDTH = 68;
/** Strip height: taller than the cover art, like a Mixxx overview waveform. */
const WAVEFORM_STRIP_HEIGHT = 168;
/** Zoom range: 1 fits the whole track; higher values show less of it around the playhead. */
const MIN_WAVEFORM_ZOOM = 1;
const MAX_WAVEFORM_ZOOM = 64;
const ZOOM_STEP = 1.6;
/** Both decks share one zoom, remembered across sessions. */
const WAVEFORM_ZOOM_KEY = "zuno.dj.waveformZoom";

function clampWaveformZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return MIN_WAVEFORM_ZOOM;
  return Math.min(MAX_WAVEFORM_ZOOM, Math.max(MIN_WAVEFORM_ZOOM, zoom));
}

function readWaveformZoom(): number {
  try {
    return clampWaveformZoom(Number(window.localStorage.getItem(WAVEFORM_ZOOM_KEY)) || MIN_WAVEFORM_ZOOM);
  } catch {
    return MIN_WAVEFORM_ZOOM;
  }
}

function formatZoom(zoom: number): string {
  return zoom < 10 ? zoom.toFixed(1).replace(/\.0$/, "") : String(Math.round(zoom));
}

const ZOOM_BUTTON =
  "grid h-6 min-w-6 place-items-center rounded-md bg-muted px-1 text-[11px] font-bold text-muted-foreground transition-colors hover:bg-primary hover:text-primary-foreground disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-muted disabled:hover:text-inherit";

/** Beat grid colour: distinct from the played/unplayed waveform and the amber hot cues. */
const BEAT_COLOR = "#38bdf8";

/**
 * Cool to warm, in twelve steps: bass (cool blue) at one end, treble (warm amber) at the other,
 * with the mids running through violet and pink. Fixed rather than theme-derived — a frequency
 * reading only reads as a reading if the colours mean the same thing in every theme.
 */
const WARMTH_COLORS = [
  "#0ea5e9",
  "#06b6d4",
  "#22d3ee",
  "#38bdf8",
  "#818cf8",
  "#a78bfa",
  "#c084fc",
  "#e879f9",
  "#f472b6",
  "#fb7185",
  "#fb923c",
  "#fbbf24",
] as const;
/** Hot-cue marker colour. */
const CUE_COLOR = "#f59e0b";

/** Everything one frame of the waveform strip needs. */
interface StripFrame {
  peaks: Uint8Array | null;
  /** Per bucket: treble share over bass share (0-255). Null paints the strip in one colour. */
  spectral: Uint8Array | null;
  grid: { firstBeatSec: number; bpm: number; durationSec: number } | null;
  cues: (number | null)[];
  durationSec: number;
  /** The visible window, in track seconds. */
  t0: number;
  windowDur: number;
  /** The playhead, in track seconds. */
  position: number;
  /** The strip's size in CSS pixels. */
  width: number;
  height: number;
  /** The theme's primary colour, for the playhead's halo. */
  primary: string;
}

/**
 * Scratch space for one frame, reused between frames. A zoomed strip redraws on every animation
 * frame, so allocating its row buffers each time would churn the heap sixty times a second.
 */
interface StripScratch {
  lefts: Float32Array;
  widths: Float32Array;
  bandRows: number[][];
}

function createStripScratch(): StripScratch {
  return {
    lefts: new Float32Array(0),
    widths: new Float32Array(0),
    bandRows: WARMTH_COLORS.map(() => []),
  };
}

/**
 * Draws one frame of the waveform strip.
 *
 * Everything happens on the canvas here: the peaks, the frequency colouring, the beat grid, the
 * hot cues and the playhead. It is a plain function rather than React state and effects on
 * purpose — a zoomed strip redraws on every animation frame, and routing that through React
 * meant a render, three memos and two array allocations per frame, which is what kept the
 * zoomed view below frame rate.
 */
function drawWaveformStrip(canvas: HTMLCanvasElement, frame: StripFrame, scratch: StripScratch): void {
  const { peaks, spectral, grid, cues, durationSec, t0, windowDur, position, width, height } = frame;
  const ratio = window.devicePixelRatio || 1;
  const pixelWidth = Math.max(1, Math.floor(width * ratio));
  const pixelHeight = Math.max(1, Math.floor(height * ratio));
  if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
  if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, pixelWidth, pixelHeight);
  if (!peaks || peaks.length === 0 || windowDur <= 0 || durationSec <= 0) return;

  const mid = pixelWidth / 2;
  /*
   * One pixel row per strip row, each taking the loudest bucket under it, so a transient never
   * disappears when the strip is shorter than the bucket count. The rows are drawn in one pass
   * per colour band rather than one per row: a fillStyle change per row would be hundreds of
   * style changes per frame.
   */
  const bands = WARMTH_COLORS.length;
  if (scratch.lefts.length !== pixelHeight) {
    scratch.lefts = new Float32Array(pixelHeight);
    scratch.widths = new Float32Array(pixelHeight);
  }
  const { lefts, widths } = scratch;
  const bandRows = scratch.bandRows;
  for (const rows of bandRows) rows.length = 0;
  for (let row = 0; row < pixelHeight; row += 1) {
    const time = t0 + ((row + 0.5) / pixelHeight) * windowDur;
    const { from, to } = bucketRangeFor(time, windowDur / pixelHeight, durationSec, peaks.length);
    let peak = 0;
    for (let i = from; i < to && i < peaks.length; i += 1) {
      if (peaks[i] > peak) peak = peaks[i];
    }
    // A floor of one pixel keeps silence visible as a thin line, not a gap.
    const half = Math.max(ratio, (peak / 255) * mid * 0.96);
    lefts[row] = mid - half;
    widths[row] = half * 2;
    let band = 0;
    if (spectral && spectral.length > 0) {
      // The warmth of the loudest bucket under the row, which is the moment the row shows.
      let warmth = 128;
      let best = -1;
      for (let i = from; i < to && i < spectral.length; i += 1) {
        if (peaks[i] > best) {
          best = peaks[i];
          warmth = spectral[i];
        }
      }
      band = warmthBand(warmth, bands);
    }
    bandRows[band].push(row);
  }

  const playedRow = Math.max(0, Math.min(pixelHeight, Math.round(((position - t0) / windowDur) * pixelHeight)));

  // Time runs top to bottom, so "played" is the rows above the playhead row.
  for (let band = 0; band < bands; band += 1) {
    const rowsOfBand = bandRows[band];
    if (rowsOfBand.length === 0) continue;
    ctx.fillStyle = WARMTH_COLORS[band];
    ctx.beginPath();
    for (const row of rowsOfBand) {
      if (row >= playedRow) continue;
      ctx.rect(lefts[row], row, widths[row], 1);
    }
    ctx.fill();
  }
  ctx.globalAlpha = 0.55;
  for (let band = 0; band < bands; band += 1) {
    const rowsOfBand = bandRows[band];
    if (rowsOfBand.length === 0) continue;
    ctx.fillStyle = WARMTH_COLORS[band];
    ctx.beginPath();
    for (const row of rowsOfBand) {
      if (row < playedRow) continue;
      ctx.rect(lefts[row], row, widths[row], 1);
    }
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  /*
   * Beat markers across the strip: a line per beat, heavy every fourth (the bar) — Mixxx's beat
   * grid. Where beats would be closer than a few pixels only bars are drawn, and where even bars
   * are that close nothing is — a fence of lines tells a DJ less than a clean waveform does.
   */
  if (grid && grid.durationSec > 0) {
    const spacing = 60 / grid.bpm;
    if (spacing > 0) {
      const beatPx = (spacing / windowDur) * pixelHeight;
      const minGap = 3 * ratio;
      const stride = beatPx >= minGap ? 1 : 4;
      if (beatPx * stride >= minGap) {
        const t1 = t0 + windowDur;
        const first = Math.ceil((t0 - grid.firstBeatSec) / spacing);
        const last = Math.floor((t1 - grid.firstBeatSec) / spacing);
        ctx.fillStyle = BEAT_COLOR;
        for (let k = first; k <= last; k += 1) {
          if (k % stride !== 0) continue;
          const y = ((grid.firstBeatSec + k * spacing - t0) / windowDur) * pixelHeight;
          ctx.globalAlpha = k % 4 === 0 ? 0.9 : 0.45;
          ctx.fillRect(0, Math.floor(y), pixelWidth, Math.max(1, Math.round((k % 4 === 0 ? 3 : 1.25) * ratio)));
        }
        ctx.globalAlpha = 1;
      }
    }
  }

  // Hot cues: amber triangles on the left edge.
  const t1 = t0 + windowDur;
  ctx.fillStyle = CUE_COLOR;
  for (const cue of cues) {
    if (cue == null || cue < t0 || cue > t1) continue;
    const y = ((cue - t0) / windowDur) * pixelHeight;
    const yy = Math.floor(y);
    ctx.beginPath();
    ctx.moveTo(0, yy - 4 * ratio);
    ctx.lineTo(7 * ratio, yy);
    ctx.lineTo(0, yy + 4 * ratio);
    ctx.closePath();
    ctx.fill();
  }

  // Playhead: a white core with a primary halo, so it reads over both the played fill and the
  // unplayed part (a primary line alone disappears into the played fill).
  const y = Math.max(0, Math.min(pixelHeight - 1, playedRow));
  ctx.save();
  ctx.shadowColor = frame.primary;
  ctx.shadowBlur = 5 * ratio;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, y, pixelWidth, Math.max(1, Math.round(ratio)));
  ctx.restore();
}

/**
 * The deck's waveform as a vertical strip at the far end of the deck — Mixxx's overview waveform
 * stood on its side: time runs top to bottom, peaks are mirrored around a centre line. Every
 * element has its own colour so the coding reads at a glance: the waveform itself is coloured by
 * frequency — bass in cool blues, treble in warm ambers — the played part at full strength and the
 * unplayed part dimmed, the beat grid blue (a thin line per beat, a heavier one every
 * fourth beat / bar — Mixxx's beat grid, src/widgets/waveformwidget.cpp), hot cues amber
 * triangles on the edge, and the playhead a glowing white line with a primary halo.
 *
 * `zoom` is shared by both decks (DJMode owns it): 1 fits the whole track, and a higher value
 * shows a window of duration/zoom centred on the playhead, so zooming one deck zooms the other.
 * Zoom with the buttons under the strip, a scroll or pinch gesture on the strip (a touchpad
 * pinch arrives as Ctrl+wheel), or double-click to fit again. While zoomed in, the strip redraws
 * on every animation frame from the engine's live clock (`getPositionSec`), so the window scrolls
 * smoothly with the playhead instead of stepping at the 100 ms display-clock rate.
 */
function DeckWaveform({
  peaks,
  spectral,
  status,
  positionSec,
  getPositionSec,
  playing,
  durationSec,
  disabled,
  grid,
  cues,
  zoom,
  onZoomChange,
  onSeekFraction,
}: {
  peaks: Uint8Array | null;
  /** Per bucket: treble share over bass share (0-255), which colours the strip cool-to-warm. */
  spectral: Uint8Array | null;
  status: WaveformStatus;
  positionSec: number;
  /** Live clock from the audio engine, sampled per animation frame while zoomed in. */
  getPositionSec?: () => number;
  /** Whether the deck is actually playing right now (decides whether the live clock is extrapolated). */
  playing: boolean;
  durationSec: number;
  disabled: boolean;
  /** Beat grid in track time, or null when there is no tempo to draw. */
  grid: { firstBeatSec: number; bpm: number; durationSec: number } | null;
  /** Hot-cue times in seconds, drawn as markers when inside the visible window. */
  cues: (number | null)[];
  zoom: number;
  onZoomChange: (zoom: number) => void;
  onSeekFraction: (fraction: number) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  // Mirror for the rAF loop below, which must not read state directly.
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const draggingRef = useRef(false);
  // Active pointers on the strip, so a two-finger pinch can zoom instead of seek.
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const pinchRef = useRef<{ startDist: number; startZoom: number } | null>(null);
  // Refs for the non-passive wheel listener, which must not be re-attached on every render.
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const onZoomChangeRef = useRef(onZoomChange);
  onZoomChangeRef.current = onZoomChange;
  const getPositionSecRef = useRef(getPositionSec);
  getPositionSecRef.current = getPositionSec;
  const positionRef = useRef(positionSec);
  positionRef.current = positionSec;
  const playingRef = useRef(playing);
  playingRef.current = playing;
  const durationRef = useRef(durationSec);
  durationRef.current = durationSec;
  const peaksRef = useRef(peaks);
  peaksRef.current = peaks;
  const spectralRef = useRef(spectral);
  spectralRef.current = spectral;
  const gridRef = useRef(grid);
  gridRef.current = grid;
  const cuesRef = useRef(cues);
  cuesRef.current = cues;
  /*
   * The Rust engine pushes position over IPC every 250 ms, so sampling its getter per frame
   * steps the playhead at 4 Hz — visibly choppy when fully zoomed in. While playing, estimate
   * the position between pushes instead: whenever the raw value changes, re-derive the playback
   * rate and extrapolate from there, clamped to the track. A paused deck keeps the raw value
   * exactly.
   *
   * The rate is fitted over the last second and a half of pushes rather than taken from the
   * newest jump alone. A jump carries one push interval's worth of the *old* rate when the fader
   * has just moved, so a single-jump rate makes the strip lurch for a quarter of a second right
   * after every tempo change — which is exactly when someone is watching it.
   */
  const clockRef = useRef({ value: positionSec, at: 0, rate: 1 });
  const pushesRef = useRef<{ at: number; value: number }[]>([]);
  useEffect(() => {
    clockRef.current = { value: positionRef.current, at: performance.now(), rate: 1 };
    pushesRef.current = [];
  }, [durationSec]);

  // While zoomed in, the visible window follows the playhead, so the strip has to scroll at
  // display frame rate — the parent's 100 ms display clock would step it at 10 Hz. The frame is
  // drawn straight onto the canvas from the animation frame: going through React state meant a
  // render, three memos and two array allocations per frame, and that is what kept the zoomed
  // strip below frame rate.
  const zoomed = status === "ready" && !disabled && durationSec > 0 && zoom > MIN_WAVEFORM_ZOOM;
  const scratch = useMemo(() => createStripScratch(), []);
  const primaryRef = useRef("#ff00ff");
  useEffect(() => {
    // `getComputedStyle` can force a synchronous style recalculation, so it is read only when the
    // theme actually changes — one attribute on <html>.
    const readPrimary = () => {
      const styles = getComputedStyle(document.documentElement);
      primaryRef.current = styles.getPropertyValue("--color-primary").trim() || "#ff00ff";
    };
    readPrimary();
    const observer = new MutationObserver(readPrimary);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);

  /** The window the strip shows for a position: the whole track at zoom 1, otherwise a window of
   *  duration/zoom around the playhead, clamped to the track. */
  const windowFor = (position: number, windowDur: number): number => {
    const duration = durationRef.current;
    if (windowDur <= 0 || windowDur >= duration) return 0;
    const maxStart = Math.max(0, duration - windowDur);
    return Math.min(Math.max(position - windowDur / 2, 0), maxStart);
  };

  useEffect(() => {
    if (!zoomed) return;
    let raf = 0;
    const loop = () => {
      const now = performance.now();
      const raw = getPositionSecRef.current?.() ?? positionRef.current;
      const clock = clockRef.current;
      if (raw !== clock.value) {
        const pushes = pushesRef.current;
        // A position that went *backwards* is a seek, not playback: the old pushes say nothing
        // about the rate after it, so the fit starts again from here.
        const seeked = raw < clock.value;
        if (seeked) pushes.length = 0;
        pushes.push({ at: now, value: raw });
        // Keep a little over a second of pushes: enough to fit a rate, short enough that a
        // deliberate tempo change is picked up quickly.
        while (pushes.length > 1 && now - pushes[0].at > 1500) pushes.shift();
        const first = pushes[0];
        const span = (now - first.at) / 1000;
        // A single push cannot fit a rate — that is what the old value is for.
        const rate = pushes.length > 1 && span > 0.05
          ? Math.min(8, Math.max(0, (raw - first.value) / span))
          : clock.rate;
        clockRef.current = { value: raw, at: now, rate };
      }
      const c = clockRef.current;
      const est = playingRef.current
        ? Math.max(0, Math.min(durationRef.current, c.value + ((now - c.at) / 1000) * c.rate))
        : c.value;
      const duration = durationRef.current;
      const windowDur = duration > 0 ? duration / Math.max(MIN_WAVEFORM_ZOOM, zoomRef.current) : 0;
      const canvas = canvasRef.current;
      if (canvas && windowDur > 0) {
        drawWaveformStrip(canvas, {
          peaks: peaksRef.current,
          spectral: spectralRef.current,
          grid: gridRef.current,
          cues: cuesRef.current,
          durationSec: duration,
          t0: windowFor(est, windowDur),
          windowDur,
          position: est,
          width: sizeRef.current.w,
          height: sizeRef.current.h,
          primary: primaryRef.current,
        }, scratch);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoomed]);
  // The DOM only needs the position for the strip's label and its accessibility value; the
  // canvas is drawn from the animation frame above, so the component itself does not have to
  // re-render at frame rate.
  const displayPosition = positionSec;

  useEffect(() => {
    const node = wrapRef.current;
    if (!node) return;
    const observer = new ResizeObserver(() => setSize({ w: Math.floor(node.clientWidth), h: Math.floor(node.clientHeight) }));
    observer.observe(node);
    setSize({ w: Math.floor(node.clientWidth), h: Math.floor(node.clientHeight) });
    return () => observer.disconnect();
  }, []);

  // Scroll or pinch on the strip zooms — a touchpad pinch arrives as Ctrl+wheel, a two-finger
  // scroll as a plain wheel event; both are handled here. Non-passive so the page never scrolls
  // instead of the waveform zooming.
  useEffect(() => {
    const node = wrapRef.current;
    if (!node) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 120 : 1;
      const dy = event.deltaY * unit;
      onZoomChangeRef.current(clampWaveformZoom(zoomRef.current * Math.exp(-dy * 0.0012)));
    };
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => node.removeEventListener("wheel", onWheel);
  }, []);

  const clampedPosition = Math.max(0, Math.min(durationSec || 0, displayPosition));
  // The visible time window: the whole track at zoom 1, otherwise duration/zoom around the
  // playhead (clamped to the track), like Mixxx's zoomed waveform following the play position.
  const windowDur = durationSec > 0 ? durationSec / Math.max(MIN_WAVEFORM_ZOOM, zoom) : 0;
  const maxStart = Math.max(0, durationSec - windowDur);
  const t0 = windowDur <= 0 || windowDur >= durationSec ? 0 : Math.min(Math.max(clampedPosition - windowDur / 2, 0), maxStart);
  const t1 = t0 + windowDur;

  /*
   * The strip is drawn by `drawWaveformStrip` in both states: here for the fitted view, and from
   * the animation frame while zoomed in. The fitted view only changes when its inputs do, so it
   * is redrawn on those changes rather than on every clock tick.
   */
  useEffect(() => {
    if (zoomed) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    drawWaveformStrip(canvas, {
      peaks,
      spectral,
      grid,
      cues,
      durationSec,
      t0,
      windowDur,
      position: clampedPosition,
      width: size.w,
      height: size.h,
      primary: primaryRef.current,
    }, scratch);
  }, [zoomed, peaks, spectral, grid, cues, durationSec, t0, windowDur, clampedPosition, size.w, size.h]);

  const seekFromEvent = (event: React.PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.height <= 0 || durationSec <= 0 || windowDur <= 0) return;
    const time = t0 + Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)) * windowDur;
    onSeekFraction(Math.max(0, Math.min(1, time / durationSec)));
  };

  const fraction = durationSec > 0 ? clampedPosition / durationSec : 0;

  return (
    <div
      ref={wrapRef}
      role="slider"
      aria-label="Track position"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(fraction * 100)}
      aria-disabled={disabled}
      title={windowDur > 0 && windowDur < durationSec
        ? `Waveform ${formatTime(t0)} – ${formatTime(t1)} · click/drag to seek · scroll or pinch to zoom (shared by both decks) · double-click to fit`
        : "Click or drag to seek · scroll or pinch to zoom (shared by both decks) · double-click to fit the whole track"}
      className={cn(
        "relative select-none overflow-hidden rounded-xl bg-background/40",
        disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer",
      )}
      style={{ width: WAVEFORM_WIDTH, height: WAVEFORM_STRIP_HEIGHT, touchAction: "none" }}
      onPointerDown={(event) => {
        if (disabled) return;
        pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
        event.currentTarget.setPointerCapture(event.pointerId);
        if (pointersRef.current.size === 2) {
          // A second finger turns the gesture into a pinch: stop seeking, start zooming.
          draggingRef.current = false;
          const [a, b] = [...pointersRef.current.values()];
          pinchRef.current = {
            startDist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
            startZoom: zoomRef.current,
          };
        } else if (pointersRef.current.size === 1) {
          draggingRef.current = true;
          seekFromEvent(event);
        }
      }}
      onPointerMove={(event) => {
        if (disabled) return;
        const point = pointersRef.current.get(event.pointerId);
        if (point) {
          point.x = event.clientX;
          point.y = event.clientY;
        }
        if (pinchRef.current && pointersRef.current.size >= 2) {
          const [a, b] = [...pointersRef.current.values()];
          const dist = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
          const pinch = pinchRef.current;
          onZoomChangeRef.current(clampWaveformZoom(pinch.startZoom * (dist / pinch.startDist)));
          pinch.startDist = dist;
        } else if (draggingRef.current) {
          seekFromEvent(event);
        }
      }}
      onPointerUp={(event) => {
        pointersRef.current.delete(event.pointerId);
        if (pointersRef.current.size < 2) pinchRef.current = null;
        if (pointersRef.current.size === 0) draggingRef.current = false;
      }}
      onPointerCancel={(event) => {
        pointersRef.current.delete(event.pointerId);
        if (pointersRef.current.size < 2) pinchRef.current = null;
        if (pointersRef.current.size === 0) draggingRef.current = false;
      }}
      onDoubleClick={() => onZoomChange(MIN_WAVEFORM_ZOOM)}
    >
      {status === "ready" ? (
        <canvas ref={canvasRef} className="block size-full" style={{ width: "100%", height: "100%" }} />
      ) : (
        <>
          {/* No peaks to draw: a vertical progress bar, so the position still reads and seeking still works. */}
          <div className="absolute inset-y-0 left-1/2 w-1.5 -translate-x-1/2 rounded-full bg-muted-foreground/25" />
          <div
            className="absolute left-1/2 top-0 w-1.5 -translate-x-1/2 rounded-full bg-primary"
            style={{ height: `${fraction * 100}%` }}
          />
          <div
            className={cn(
              "pointer-events-none absolute inset-x-0 bottom-0 bg-background/70 p-1 text-center text-[8px] font-semibold leading-tight text-muted-foreground",
              status === "loading" && "animate-pulse",
            )}
          >
            {status === "loading" && "Analysing…"}
            {status === "unavailable" && "Not ready"}
          </div>
        </>
      )}
    </div>
  );
}

/** Zoom controls under a deck's waveform strip; they drive the one zoom both decks share. */
function WaveformZoomControls({ zoom, onZoomChange }: { zoom: number; onZoomChange: (zoom: number) => void }) {
  return (
    <div className="flex items-center gap-1" title="Waveform zoom — shared by both decks">
      <button type="button" aria-label="Zoom waveform out" disabled={zoom <= MIN_WAVEFORM_ZOOM} onClick={() => onZoomChange(zoom / ZOOM_STEP)} className={ZOOM_BUTTON}>−</button>
      <button
        type="button"
        aria-label="Fit the whole track in the waveform"
        onClick={() => onZoomChange(MIN_WAVEFORM_ZOOM)}
        className={cn(ZOOM_BUTTON, "w-10 tabular-nums")}
      >
        {zoom <= MIN_WAVEFORM_ZOOM ? "FIT" : `×${formatZoom(zoom)}`}
      </button>
      <button type="button" aria-label="Zoom waveform in" disabled={zoom >= MAX_WAVEFORM_ZOOM} onClick={() => onZoomChange(zoom * ZOOM_STEP)} className={ZOOM_BUTTON}>+</button>
    </div>
  );
}

const TEMPO_BUTTON =
  "h-7 rounded-lg bg-muted px-2 text-[10px] font-bold transition-colors hover:bg-primary hover:text-primary-foreground disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-muted disabled:hover:text-inherit";

/**
 * BPM readout and pitch fader for one deck.
 *
 * The big number is what is *heard*: the track's own BPM scaled by the fader and by Settings'
 * playback speed, because that is what has to match the other deck. The track's own BPM sits
 * underneath it, so it is always clear what the fader is moving away from.
 */
function TempoPanel({ side, view, actions }: { side: "A" | "B"; view: DeckTempoView; actions: DeckTempoActions }) {
  // What is heard is track BPM × global rate × fader; a key shift moves pitch only, never tempo.
  const heard = view.bpm === null ? null : heardBpm(view.bpm, view.percent, view.globalRate);
  const uncertain = view.bpm !== null && !view.overridden && view.confidence < RELIABLE_CONFIDENCE;
  const keyUncertain = view.key !== null && view.keyConfidence < RELIABLE_KEY_CONFIDENCE;
  return (
    <div className="mt-2 rounded-xl bg-background/70 p-2">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-baseline gap-2">
            <span className="text-xl font-bold tabular-nums">{view.analysing && view.bpm === null ? "…" : formatBpm(heard)}</span>
            <span className="text-[10px] font-bold tracking-widest text-muted-foreground">BPM</span>
            {uncertain && (
              <span
                title="The measurement was not confident — check it by ear, or tap the tempo yourself."
                className="rounded-md bg-primary/15 px-1.5 py-0.5 text-[9px] font-bold text-primary"
              >
                CHECK
              </span>
            )}
            {view.overridden && (
              <span className="rounded-md bg-muted px-1.5 py-0.5 text-[9px] font-bold text-muted-foreground">SET</span>
            )}
          </div>
          <div className="text-[10px] tabular-nums text-muted-foreground">
            track {formatBpm(view.bpm)} · fader {formatPercent(view.percent)}
          </div>
          <div className="mt-1 flex items-center gap-1.5">
            <span className="text-[10px] font-bold tracking-widest text-muted-foreground">KEY</span>
            <span className="text-xs font-bold tabular-nums">{view.effectiveKey ? keyNoteLabel(view.effectiveKey) ?? "—" : "—"}</span>
            {view.key !== null && view.keyShift !== 0 && (
              <span className="text-[10px] tabular-nums text-muted-foreground">
                {keyNoteLabel(view.key) ?? view.key} {view.keyShift > 0 ? "+" : ""}{view.keyShift}
              </span>
            )}
            {keyUncertain && (
              <span
                title="The key measurement was not confident — check it by ear before mixing on it."
                className="rounded-md bg-primary/15 px-1.5 py-0.5 text-[9px] font-bold text-primary"
              >
                CHECK
              </span>
            )}
            <div className="ml-auto flex shrink-0 items-center gap-1">
              <select
                aria-label={`Deck ${side} key`}
                value={view.effectiveKey ?? ""}
                disabled={view.keyOptions === null}
                onChange={(event) => actions.onKeySelect(event.target.value)}
                title={
                  view.keyOptions === null
                    ? "No measured key for this track"
                    : "Shift this deck's key (pitch only — the tempo stays put)"
                }
                className="h-7 max-w-24 truncate rounded-lg bg-muted px-1.5 text-[10px] font-bold disabled:cursor-not-allowed disabled:opacity-40"
              >
                {view.keyOptions === null && <option value="">—</option>}
                {(view.keyOptions ?? []).map((label) => (
                  <option key={label} value={label}>
                    {keyNoteLabel(label) ?? label}
                    {label === view.key ? " (orig)" : ""}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => actions.onKeySelect(null)}
                disabled={view.keyShift === 0}
                title="Back to the track's own key"
                className={TEMPO_BUTTON}
              >
                0
              </button>
            </div>
          </div>
        </div>
        <div className="flex shrink-0 gap-1">
          <button type="button" onClick={actions.onTap} title="Tap along with the beat to set the BPM" className={TEMPO_BUTTON}>TAP</button>
          <button type="button" onClick={actions.onHalve} disabled={view.bpm === null} title="Measured an octave too high: halve it" className={TEMPO_BUTTON}>½</button>
          <button type="button" onClick={actions.onDouble} disabled={view.bpm === null} title="Measured an octave too low: double it" className={TEMPO_BUTTON}>×2</button>
          {view.overridden && (
            <button type="button" onClick={actions.onClearBpm} title="Go back to the measured BPM" className={TEMPO_BUTTON}>↺</button>
          )}
        </div>
      </div>

      <div className="mt-3 flex items-center gap-2">
        <span className="text-[10px] font-bold tracking-widest text-muted-foreground">TEMPO</span>
        {/* The fader runs -range..+range, so the track's own tempo (0%) is exactly the midpoint — the
            tick above the slider marks it, and the fader snaps onto it when dragged close. */}
        <div className="relative min-w-0 flex-1">
          <div
            aria-hidden
            title="Original tempo"
            className="pointer-events-none absolute -top-1 left-1/2 h-1.5 w-0.5 -translate-x-1/2 rounded bg-primary"
          />
          <input
            aria-label={`Deck ${side} tempo`}
            type="range"
            min={-view.range}
            max={view.range}
            step={0.1}
            value={view.percent}
            onChange={(event) => actions.onPercent(snapPercent(Number(event.target.value)))}
            onDoubleClick={() => actions.onPercent(0)}
            className="min-w-0 w-full accent-[var(--color-primary)]"
          />
        </div>
        <button
          type="button"
          onClick={actions.onSync}
          disabled={!view.canSync}
          title={view.canSync ? "Match this deck's tempo to the other deck's" : "Needs a BPM on both decks"}
          className={TEMPO_BUTTON}
        >
          SYNC
        </button>
        <button
          type="button"
          onClick={actions.onKeylock}
          title={view.keylock
            ? "Keylock on: the tempo fader keeps the pitch. Click to let the pitch move with speed"
            : "Keylock off: the tempo fader changes pitch with speed, like a turntable. Click to keep the pitch"}
          className={cn(TEMPO_BUTTON, view.keylock && "bg-primary text-primary-foreground")}
        >
          KEY
        </button>
        <button type="button" onClick={() => actions.onPercent(0)} title="Back to the track's own tempo" className={TEMPO_BUTTON}>0</button>
      </div>

      <div className="mt-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          {TEMPO_RANGES.map((range) => (
            <button
              key={range}
              type="button"
              onClick={() => actions.onRange(range)}
              className={cn(
                "h-6 rounded-md px-2 text-[9px] font-bold transition-colors",
                view.range === range ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:bg-muted/70",
              )}
            >
              ±{range}%
            </button>
          ))}
        </div>
        {view.notice && <span className="min-w-0 truncate text-[10px] text-muted-foreground">{view.notice}</span>}
      </div>
    </div>
  );
}

function Deck({
  side,
  track,
  position,
  getPositionSec,
  duration,
  playing,
  trim,
  peaks,
  spectral,
  waveformStatus,
  locked,
  onPlay,
  onCue,
  onSeek,
  onHotCue,
  onTrim,
  hotCues,
  dragState,
  grid,
  zoom,
  onZoomChange,
  tempo,
  tempoActions,
}: {
  side: "A" | "B";
  track: Track | null;
  position: number;
  /** Live clock from the audio engine, used to scroll the waveform smoothly while zoomed in. */
  getPositionSec?: () => number;
  duration: number;
  playing: boolean;
  trim: number;
  peaks: Uint8Array | null;
  /** Per bucket: treble share over bass share (0-255), which colours the strip cool-to-warm. */
  spectral: Uint8Array | null;
  waveformStatus: WaveformStatus;
  /** True while a MIX A → B is running: transport is the native crossfade's, not the person's. */
  locked: boolean;
  onPlay: () => void;
  onCue: () => void;
  onSeek: (value: number) => void;
  onHotCue: (index: number) => void;
  onTrim: (value: number) => void;
  hotCues: (number | null)[];
  /** A queue track is being dragged: null = no drag, otherwise which deck (if any) it is over. */
  dragState: DragTarget;
  grid: { firstBeatSec: number; bpm: number; durationSec: number } | null;
  /** Waveform zoom shared by both decks (DJMode owns the value). */
  zoom: number;
  onZoomChange: (zoom: number) => void;
  tempo: DeckTempoView;
  tempoActions: DeckTempoActions;
}) {
  const dragging = dragState !== null;
  const isDropTarget = dragState === side;

  return (
    <section
      data-deck-drop={side}
      className={cn(
        "relative min-w-0 flex-1 rounded-2xl bg-card/80 p-3 shadow-2xl shadow-black/20 transition-shadow",
        dragging && "ring-2 ring-primary/30",
        isDropTarget && "bg-primary/10 ring-primary",
      )}
    >
      {dragging && (
        // Covers the deck while a track is being dragged so the target is unmistakable, and is
        // pointer-events-none so hit-testing still lands on the section underneath.
        <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center rounded-2xl bg-background/60">
          <span className={cn(
            "rounded-full px-4 py-2 text-xs font-bold tracking-widest",
            isDropTarget ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground",
          )}>
            {isDropTarget ? `RELEASE TO LOAD ON DECK ${side}` : `DROP ON DECK ${side}`}
          </span>
        </div>
      )}
      <div className="mb-3 flex items-center justify-between gap-3">
        {/*
          min-w-0 is what lets ScrollingText ever see an overflow: a flex item will not shrink
          below the width of its content, and until the title is known to overflow it is still
          laid out in flow — so without this the column just grows to the full title, nothing
          overflows, nothing scrolls, and the header pushes the TRIM control out instead.
        */}
        <div className="min-w-0">
          <div className="text-[10px] font-bold tracking-[0.22em] text-primary">DECK {side}</div>
          <ScrollingText className="mt-0.5 text-base font-semibold">{track?.title ?? "Load a track"}</ScrollingText>
          <ScrollingText className="text-xs text-muted-foreground">{track?.artist ?? "Choose a song from the library"}</ScrollingText>
        </div>
        <div className="flex shrink-0 items-center gap-3 text-[10px] font-semibold text-muted-foreground">
          <label className="flex items-center gap-1.5">
            <span className="tracking-widest">TRIM</span>
            <input
              aria-label={`Deck ${side} trim`}
              type="range"
              min={MIN_TRIM}
              max={MAX_TRIM}
              step={0.01}
              value={trim}
              onChange={(event) => onTrim(Number(event.target.value))}
              className="w-16 accent-[var(--color-primary)]"
            />
          </label>
        </div>
      </div>

      {/*
        Cover art at one end of the deck, its vertical waveform strip at the far end: deck A keeps
        the strip on the right, deck B mirrors it on the left, so the two strips stand beside each
        other in the middle. The zoom controls under the strip drive the one zoom value both decks
        share.
      */}
      <div className={cn("mb-3 flex items-center justify-between gap-3", side === "B" && "flex-row-reverse")}>
        <div className="relative grid size-32 shrink-0 place-items-center overflow-hidden rounded-xl bg-muted shadow-lg">
          {track?.artworkUrl ? (
            <TrackArtwork artworkUrl={track.artworkUrl} className="size-full" size={180} iconSize={28} />
          ) : <MusicNoteIcon size={32} className="text-muted-foreground" />}
          <div className="pointer-events-none absolute inset-0 rounded-xl ring-1 ring-inset ring-white/10" />
        </div>
        <div className="flex flex-col items-center gap-1.5">
          <DeckWaveform
            peaks={peaks}
            spectral={spectral}
            status={waveformStatus}
            positionSec={position}
            getPositionSec={getPositionSec}
            playing={playing}
            durationSec={duration}
            disabled={locked || !duration}
            grid={grid}
            cues={hotCues}
            zoom={zoom}
            onZoomChange={onZoomChange}
            onSeekFraction={(fraction) => onSeek(fraction * duration)}
          />
          <WaveformZoomControls zoom={zoom} onZoomChange={onZoomChange} />
        </div>
      </div>

      <div className="mb-2 rounded-xl bg-background/70 p-1.5">
        <input
          aria-label={`Deck ${side} position`}
          type="range"
          min={0}
          max={Math.max(0.01, duration)}
          step={0.01}
          value={Math.min(position, duration || 0)}
          disabled={locked}
          onChange={(event) => onSeek(Number(event.target.value))}
          className="mt-1 w-full accent-[var(--color-primary)] disabled:opacity-50"
        />
        <div className="flex justify-between text-[10px] text-muted-foreground">
          <span>{formatTime(position)}</span><span>{formatTime(duration)}</span>
        </div>
      </div>

      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
        <button type="button" onClick={onCue} disabled={locked} className="h-9 rounded-xl bg-muted text-xs font-bold hover:bg-muted/80 disabled:opacity-50">CUE</button>
        <button type="button" onClick={onPlay} disabled={locked} className="grid size-11 place-items-center rounded-full bg-primary text-primary-foreground shadow-lg shadow-primary/20 disabled:opacity-50">
          {playing ? <PauseIcon size={17} /> : <PlayIcon size={17} />}
        </button>
        <div className="grid grid-cols-4 gap-1">
          {hotCues.map((cue, index) => (
            <button key={index} type="button" onClick={() => onHotCue(index)} disabled={locked} className={cn("h-9 rounded-lg text-[10px] font-bold disabled:opacity-50", cue == null ? "bg-muted text-muted-foreground" : "bg-primary/20 text-primary")}>
              {cue == null ? `C${index + 1}` : formatTime(cue)}
            </button>
          ))}
        </div>
      </div>

      <TempoPanel side={side} view={tempo} actions={tempoActions} />
    </section>
  );
}

const EMPTY_QUEUE: Track[] = [];
const selectQueue = (session: PlayerSession | null) => session?.queue ?? EMPTY_QUEUE;
const sameTracks = (a: Track[], b: Track[]) =>
  a.length === b.length && a.every((track, index) => track === b[index]);

/**
 * The queue, with a stable identity.
 *
 * `exportSession()` builds a fresh `queue` array on every player emit, so reading
 * `session.queue` hands back a "new" queue far more often than the queue changes. Comparing by
 * track identity keeps the previous array while the tracks are the same, which is what lets the
 * lists below sit out the DJ surface's frequent position re-renders.
 */
function useStableQueue(): Track[] {
  return usePlayerSessionSelector(selectQueue, sameTracks);
}

const EMPTY_HISTORY: Track[] = [];
const selectHistory = (session: PlayerSession | null) => session?.history ?? EMPTY_HISTORY;

/**
 * The played-from-queue history, with the same stable identity as the queue: `history` is
 * re-sliced on every player emit, and comparing by track identity keeps the list below from
 * re-rendering on emits that never touched it.
 */
function useStableHistory(): Track[] {
  return usePlayerSessionSelector(selectHistory, sameTracks);
}

/**
 * Where a queue track being dragged currently is: `null` when nothing is being dragged, `"none"`
 * while dragging over empty space, otherwise the deck under the pointer. One value instead of a
 * flag plus a target keeps the page to a re-render when a drag starts, ends, or crosses a deck —
 * not on every pointer move, which stays inside `DjQueue`.
 */
type DragTarget = "A" | "B" | "none" | null;

const DRAG_THRESHOLD_PX = 6;
const EDGE_SCROLL_ZONE_PX = 56;
const EDGE_SCROLL_MAX_STEP_PX = 16;

function deckUnderPoint(x: number, y: number): "A" | "B" | null {
  const side = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-deck-drop]")?.dataset.deckDrop;
  return side === "A" || side === "B" ? side : null;
}

const DECK_BUTTON =
  "grid size-7 place-items-center rounded-lg text-[11px] font-bold transition-colors";

const QueueRow = memo(function QueueRow({
  track,
  index,
  isA,
  isB,
  playing,
  onPress,
  onLoadA,
  onLoadB,
  onRemove,
}: {
  track: Track;
  index: number;
  isA: boolean;
  isB: boolean;
  playing: boolean;
  onPress: (event: React.PointerEvent<HTMLElement>, track: Track) => void;
  onLoadA: (track: Track) => void;
  onLoadB: (track: Track) => void;
  /** Queue view only: drops this row's track from the queue. */
  onRemove?: (index: number) => void;
}) {
  // One track may ride both decks at once, so A+B is its own badge; alone on A it is
  // PLAYING/LOADED, alone on B just CUED.
  const status = isA && isB ? "A+B" : isA ? (playing ? "PLAYING" : "LOADED") : isB ? "CUED" : null;
  return (
    <div
      onPointerDown={(event) => onPress(event, track)}
      // The artwork is an <img>, which the browser would otherwise start dragging natively —
      // cancelling the pointer stream this row's own drag depends on.
      onDragStart={(event) => event.preventDefault()}
      // pan-y keeps the list scrollable by touch; only the grip below opts out of that.
      style={{ touchAction: "pan-y" }}
      className={cn(
        "flex cursor-grab select-none flex-col gap-1 rounded-xl px-2.5 py-2 hover:bg-white/5 active:cursor-grabbing",
        (isA || isB) && "bg-primary/10 ring-1 ring-primary/20",
      )}
    >
      {/* Top line: grip, artwork and the title — the title gets the whole row width minus
          those two, because the queue column is narrow and the title is the part worth reading. */}
      <div className="flex items-center gap-2">
        <span
          data-drag-handle
          aria-hidden="true"
          style={{ touchAction: "none" }}
          className="grid size-5 shrink-0 place-items-center text-muted-foreground/60"
        >
          <svg width="9" height="12" viewBox="0 0 10 14" fill="currentColor">
            <circle cx="2" cy="2" r="1.2" /><circle cx="8" cy="2" r="1.2" />
            <circle cx="2" cy="7" r="1.2" /><circle cx="8" cy="7" r="1.2" />
            <circle cx="2" cy="12" r="1.2" /><circle cx="8" cy="12" r="1.2" />
          </svg>
        </span>
        <TrackArtwork artworkUrl={track.artworkUrl} className="size-8 shrink-0 rounded-lg" size={40} iconSize={13} />
        <span className="min-w-0 flex-1">
          {/* Same scrolling treatment as the deck titles: a long title scrolls instead of clipping.
              No display class here — ScrollingText forwards className into Marquee, where a
              trailing "block" would win twMerge and stack the marquee's two tracks on two lines. */}
          <ScrollingText className="text-xs font-semibold">{track.title}</ScrollingText>
        </span>
        {status && <span className="shrink-0 text-[9px] font-bold text-primary">{status}</span>}
      </div>
      {/* Bottom line, indented under the artwork: position, artist and the A/B/remove buttons,
          out of the title's way. */}
      <div className="flex items-center gap-2 pl-7">
        <span className="w-4 shrink-0 text-center text-[9px] font-bold text-muted-foreground">{index + 1}</span>
        <span className="min-w-0 flex-1 truncate text-[10px] text-muted-foreground">{track.artist}</span>
        <div className="flex shrink-0 gap-1">
          <button
            type="button"
            disabled={isA}
            onClick={() => onLoadA(track)}
            aria-label={`Load ${track.title} on Deck A`}
            title={isA ? "Already on Deck A" : "Load on Deck A"}
            className={cn(
              DECK_BUTTON,
              "size-6 text-[10px]",
              isA
                ? "bg-primary text-primary-foreground"
                : "bg-muted text-muted-foreground hover:bg-primary hover:text-primary-foreground",
            )}
          >
            A
          </button>
          <button
            type="button"
            // The same song may sit on both decks — that is a deliberate load — so only
            // "already on B" disables this.
            disabled={isB}
            onClick={() => onLoadB(track)}
            aria-label={`Load ${track.title} on Deck B`}
            title={isB ? "Already on Deck B" : "Load on Deck B"}
            className={cn(
              DECK_BUTTON,
              "size-6 text-[10px]",
              isB
                ? "bg-primary text-primary-foreground"
                : "bg-muted text-muted-foreground hover:bg-primary hover:text-primary-foreground",
            )}
          >
            B
          </button>
          {onRemove && (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onRemove(index);
              }}
              aria-label={`Remove ${track.title} from the queue`}
              title="Remove from queue"
              className="grid size-6 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
            >
              <TrashIcon size={12} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
});

/**
 * The one queue, in place of the old Deck A queue, "load on deck" picker and Deck B quick-load
 * list — all three were the same list of the same tracks, differing only in which deck a click
 * sent it to. Now each row says so itself: an A and a B button, or drag the row onto a deck.
 *
 * Dragging a row is pointer-event based, like the sidebar's reordering — touch screens do not
 * fire HTML5 drags for them. External drops, by contrast, arrive as HTML5 drag events on this
 * panel: the webview's own drag-drop handler is off (`dragDropEnabled` in tauri.conf.json),
 * because with it on WebView2 swallows a browser link drag before any HTML5 event fires. The
 * drag position lives in this component, not in `DJMode`, so a drag does not re-render the
 * decks and their clocks on every pointer move.
 */
const DjQueue = memo(function DjQueue({
  deckAId,
  deckBId,
  playing,
  scrollRef,
  onLoadA,
  onLoadB,
  onDragTarget,
  onAddLocalFiles,
  onRemove,
}: {
  deckAId: string | null;
  deckBId: string | null;
  playing: boolean;
  scrollRef: React.RefObject<HTMLElement | null>;
  onLoadA: (track: Track) => void;
  onLoadB: (track: Track) => void;
  onDragTarget: (target: DragTarget) => void;
  onAddLocalFiles: () => void;
  /** Drops the queue row at this index. Queue view only — history rows have no trash. */
  onRemove: (index: number) => void;
}) {
  const queue = useStableQueue();
  const history = useStableHistory();
  const [view, setView] = useState<"queue" | "history">("queue");
  /* True while an external drag (OS files or a browser link) hovers this panel. */
  const [dropHover, setDropHover] = useState(false);
  /* Enter/leave fire per child element, so the hover clears only when the panel is left. */
  const dragDepthRef = useRef(0);

  /*
   * Drops arrive as HTML5 drag events on this panel: in-app drags (tracks from any list,
   * playlists from the sidebar) under the zuno MIME, plus OS files/folders and browser
   * links. preventDefault on dragover is what makes the element a drop target at all;
   * stopPropagation keeps the window-level fallback in App from importing the same drop
   * twice. importDropDataTransfer orders them: payload first, then files (a file dragged
   * out of a browser download page carries both a file and a URL, and the local file is
   * the one worth queueing), then a link. Folders pass through — local_audio_scan accepts
   * them like the file dialog.
   */
  const handleDragEnter = (event: React.DragEvent) => {
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current += 1;
    setDropHover(true);
  };
  const handleDragOver = (event: React.DragEvent) => {
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "copy";
    setDropHover(true);
  };
  const handleDragLeave = (event: React.DragEvent) => {
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDropHover(false);
  };
  const handleDrop = (event: React.DragEvent) => {
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current = 0;
    setDropHover(false);
    importDropDataTransfer(event.dataTransfer);
  };
  /* null = idle, string = the draft name being edited. */
  const [saveDraft, setSaveDraft] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved">("idle");
  const [ghost, setGhost] = useState<{ track: Track; x: number; y: number; over: "A" | "B" | null } | null>(null);
  const teardownRef = useRef<(() => void) | null>(null);

  // History is stored oldest-first; the panel reads it newest-first, like the History page.
  // The song playing right now is history's newest entry and still sits in the queue, so the
  // history view leaves it out — showing it in both lists at once reads as a duplicate.
  const historyNewestFirst = [...history].reverse();
  if (historyNewestFirst[0]?.id === deckAId) historyNewestFirst.shift();
  const list = view === "queue" ? queue : historyNewestFirst;

  /*
   * Saves whichever list is showing — the queue, or the songs the queue has already played —
   * as a playlist. Local files are filtered out because YouTube playlists cannot hold them.
   */
  const handleSave = async () => {
    if (saveDraft === null || saveState === "saving") return;
    const title = saveDraft.trim();
    if (!title) return;

    const trackIds = list.map((track) => track.id).filter((id) => !id.startsWith("local:"));
    setSaveState("saving");
    try {
      await libraryController.createPlaylist(title, { trackIds });
      setSaveDraft(null);
      setSaveState("saved");
      window.setTimeout(() => setSaveState("idle"), 2000);
    } catch (error) {
      logInternalError("DjQueue.saveAsPlaylist failed", error);
      setSaveState("idle");
    }
  };

  const switchView = (next: "queue" | "history") => {
    setSaveDraft(null);
    setView(next);
  };

  // Closing DJ Mode mid-drag must not leave window listeners attached, or the cursor and text
  // selection locked the way a drag sets them.
  useEffect(() => () => teardownRef.current?.(), []);

  const onPress = useCallback((event: React.PointerEvent<HTMLElement>, track: Track) => {
    if (event.button !== 0 || teardownRef.current) return;
    const target = event.target as HTMLElement;
    // A and B buttons are clicks, not drag handles.
    if (target.closest("button")) return;
    // By touch only the grip starts a drag, so the rest of the row still scrolls the list.
    if (event.pointerType === "touch" && !target.closest("[data-drag-handle]")) return;

    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startY = event.clientY;
    let x = startX;
    let y = startY;
    let dragging = false;
    let over: "A" | "B" | null = null;
    let frame = 0;

    const updateOver = () => {
      const next = deckUnderPoint(x, y);
      if (next === over) return;
      over = next;
      onDragTarget(next ?? "none");
    };

    // The decks sit above the queue, so a long page needs scrolling mid-drag. Also re-tests what
    // is under the pointer each frame: scrolling moves a deck under a pointer that is not moving.
    const autoScroll = () => {
      const container = scrollRef.current;
      if (container) {
        const rect = container.getBoundingClientRect();
        if (y < rect.top + EDGE_SCROLL_ZONE_PX) {
          container.scrollTop -= Math.min(EDGE_SCROLL_MAX_STEP_PX, Math.ceil((rect.top + EDGE_SCROLL_ZONE_PX - y) / 3));
        } else if (y > rect.bottom - EDGE_SCROLL_ZONE_PX) {
          container.scrollTop += Math.min(EDGE_SCROLL_MAX_STEP_PX, Math.ceil((y - (rect.bottom - EDGE_SCROLL_ZONE_PX)) / 3));
        }
        updateOver();
        setGhost((current) => (current && current.over !== over ? { ...current, over } : current));
      }
      frame = requestAnimationFrame(autoScroll);
    };

    const move = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      x = moveEvent.clientX;
      y = moveEvent.clientY;
      if (!dragging) {
        // Below the threshold this is still a click or a text-select attempt, not a drag.
        if (Math.hypot(x - startX, y - startY) < DRAG_THRESHOLD_PX) return;
        dragging = true;
        document.body.style.userSelect = "none";
        document.body.style.cursor = "grabbing";
        onDragTarget("none");
        frame = requestAnimationFrame(autoScroll);
      }
      updateOver();
      setGhost({ track, x, y, over });
    };

    const finish = (commit: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key);
      cancelAnimationFrame(frame);
      teardownRef.current = null;
      if (!dragging) return;
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
      setGhost(null);
      onDragTarget(null);
      if (commit && over) (over === "A" ? onLoadA : onLoadB)(track);
    };
    const up = (upEvent: PointerEvent) => {
      if (upEvent.pointerId === pointerId) finish(true);
    };
    const cancel = (cancelEvent: PointerEvent) => {
      if (cancelEvent.pointerId === pointerId) finish(false);
    };
    const key = (keyEvent: KeyboardEvent) => {
      if (keyEvent.key === "Escape") finish(false);
    };

    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key);
    teardownRef.current = () => finish(false);
  }, [onDragTarget, onLoadA, onLoadB, scrollRef]);

  return (
    <div
      data-dj-queue
      title="Drop songs, playlists, audio files or a browser link here to add to the queue"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={cn(
        // Beside the decks (wide) the queue fills its quarter column's full height; stacked
        // (narrow) it keeps the old 30rem cap and the page scrolls.
        "relative flex max-h-[30rem] min-h-0 min-w-0 flex-1 flex-col rounded-2xl bg-card/60 p-3 @3xl/djmode:max-h-none",
        dropHover && "ring-2 ring-primary",
      )}
    >
      {dropHover && (
        <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center rounded-2xl bg-primary/15 text-xs font-bold tracking-widest text-primary">
          DROP TO ADD TO QUEUE
        </div>
      )}
      {/* flex-wrap so every control stays inside the panel even when the queue is a narrow
          quarter column: the buttons wrap to a second line instead of overflowing the card. */}
      <div className="mb-3 flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="text-xs font-bold tracking-widest">
          {view === "queue" ? "QUEUE" : "HISTORY"}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="tablist"
            aria-label="Queue or history"
            className="flex rounded-full bg-muted p-0.5"
          >
            {(["queue", "history"] as const).map((option) => (
              <button
                key={option}
                type="button"
                role="tab"
                aria-selected={view === option}
                onClick={() => switchView(option)}
                className={cn(
                  "rounded-full px-2 py-1 text-[9px] font-bold tracking-wider transition-colors",
                  view === option
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {option === "queue" ? "QUEUE" : "HISTORY"}
              </button>
            ))}
          </div>
          {view === "queue" && (
            <button
              type="button"
              onClick={onAddLocalFiles}
              title="Pick audio files from your PC and add them to the queue"
              className="rounded-full bg-primary px-2.5 py-1 text-[9px] font-bold tracking-wider text-primary-foreground transition-colors hover:bg-primary/90"
            >
              + ADD FROM PC
            </button>
          )}
          {list.length > 0 && (
            <button
              type="button"
              onClick={() =>
                setSaveDraft((draft) =>
                  draft === null ? (view === "history" ? "My history" : "My queue") : null,
                )
              }
              aria-expanded={saveDraft !== null}
              title={view === "history" ? "Save history as a playlist" : "Save the queue as a playlist"}
              className={cn(
                "grid size-6 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-background hover:text-foreground",
                saveState === "saved" && "text-primary",
              )}
            >
              {saveState === "saving" ? (
                <Loader variant="spinner" size={13} />
              ) : saveState === "saved" ? (
                <CheckIcon size={13} aria-hidden="true" />
              ) : (
                <PlaylistAddIcon size={13} aria-hidden="true" />
              )}
              <span className="sr-only">
                {view === "history" ? "Save history as a playlist" : "Save the queue as a playlist"}
              </span>
            </button>
          )}
          <span className="rounded-full bg-muted px-2 py-1 text-[9px] font-bold text-muted-foreground">
            {view === "queue" ? `${queue.length} TRACKS` : `${history.length} PLAYED`}
          </span>
        </div>
      </div>
      {saveDraft !== null && (
        <div className="mb-2 flex shrink-0 items-center gap-2 rounded-xl bg-background/60 p-2">
          <input
            autoFocus
            value={saveDraft}
            onChange={(event) => setSaveDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void handleSave();
              if (event.key === "Escape") setSaveDraft(null);
            }}
            aria-label="New playlist name"
            className="w-full min-w-0 rounded-lg bg-card px-2 py-1 text-xs text-foreground outline-none focus:ring-1 focus:ring-inset focus:ring-border"
          />
          <span className="shrink-0 text-[10px] text-muted-foreground">
            {list.length} {list.length === 1 ? "song" : "songs"}
          </span>
          <button
            type="button"
            onClick={() => setSaveDraft(null)}
            className="shrink-0 rounded-full px-2 py-1 text-[9px] font-bold text-muted-foreground transition-colors hover:text-foreground"
          >
            CANCEL
          </button>
          <button
            type="button"
            disabled={saveState === "saving" || !saveDraft.trim()}
            onClick={() => void handleSave()}
            className="shrink-0 rounded-full bg-primary px-2.5 py-1 text-[9px] font-bold tracking-wider text-primary-foreground transition-colors hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-50"
          >
            {saveState === "saving" ? "SAVING..." : "SAVE"}
          </button>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-auto pr-1">
        {list.map((track, index) => (
          <QueueRow
            // History can hold the same track twice; the index keeps those keys distinct.
            key={view === "queue" ? track.id : `${track.id}:${index}`}
            track={track}
            index={index}
            isA={deckAId === track.id}
            isB={deckBId === track.id}
            playing={playing}
            onPress={onPress}
            onLoadA={onLoadA}
            onLoadB={onLoadB}
            onRemove={view === "queue" ? onRemove : undefined}
          />
        ))}
        {!list.length && (
          <div className="py-6 text-center text-xs text-muted-foreground">
            {view === "queue"
              ? "Add tracks to the main Zuno queue."
              : "Nothing played yet — songs you start on Deck A or B land here."}
          </div>
        )}
      </div>
      {ghost && createPortal(
        // In a portal on <body>: DJ Mode sits inside overflow-hidden, possibly transformed,
        // ancestors, which would clip a fixed-position ghost or anchor it to the wrong box.
        <div
          className="pointer-events-none fixed z-[200] flex w-60 items-center gap-2 rounded-xl bg-card px-3 py-2 shadow-2xl ring-1 ring-primary/40"
          style={{ left: ghost.x + 14, top: ghost.y + 14 }}
        >
          <TrackArtwork artworkUrl={ghost.track.artworkUrl} className="size-8 rounded-md" size={40} iconSize={14} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-xs font-semibold">{ghost.track.title}</span>
            <span className="block truncate text-[10px] text-muted-foreground">{ghost.track.artist}</span>
          </span>
          {ghost.over && (
            <span className="rounded-md bg-primary px-1.5 py-0.5 text-[9px] font-bold text-primary-foreground">
              → DECK {ghost.over}
            </span>
          )}
        </div>,
        document.body,
      )}
    </div>
  );
});

export function DJMode({ session, playerController, onClose }: DJModeProps) {
  const [deckB, setDeckB] = useState<Track | null>(
    session.queue[session.queueIndex + 1] ?? session.queue.find((track) => track.id !== session.currentTrack?.id) ?? null,
  );
  const [crossfader, setCrossfader] = useState(0);
  // Remember the actual mixer levels so loading/starting Deck A never overwrites Deck B.
  const [deckMixVolumes, setDeckMixVolumes] = useState<[number, number]>([1, 0]);
  const [deckBPlaying, setDeckBPlaying] = useState(false);
  const [deckBDuration, setDeckBDuration] = useState(0);
  const [deckBPosition, setDeckBPosition] = useState(0);
  const [deckBStartedAt, setDeckBStartedAt] = useState<number | null>(null);
  const [deckAPosition, setDeckAPosition] = useState(0);
  const [hotCuesA, setHotCuesA] = useState<(number | null)[]>([null, null, null, null]);
  const [hotCuesB, setHotCuesB] = useState<(number | null)[]>([null, null, null, null]);
  // Which deck a dragged queue track is over (null: nothing is being dragged). See DragTarget.
  const [dragTarget, setDragTarget] = useState<DragTarget>(null);
  // The scrolling page body, so a drag near its top or bottom edge can scroll it.
  const scrollRef = useRef<HTMLDivElement | null>(null);

  // Waveform zoom is one value for both decks — zooming one deck's strip zooms the other's too —
  // and it is remembered across sessions.
  const [waveformZoom, setWaveformZoomState] = useState<number>(readWaveformZoom);
  const setWaveformZoom = useCallback((zoom: number) => {
    const clamped = clampWaveformZoom(zoom);
    setWaveformZoomState(clamped);
    try {
      window.localStorage.setItem(WAVEFORM_ZOOM_KEY, String(clamped));
    } catch {
      // Private mode or a full quota: the zoom just does not outlive the session.
    }
  }, []);

  // --- tempo: one hook owns the analysis, faders, BPM overrides, SYNC and the engine send ------
  const deckA = session.currentTrack;
  const djTempo = useDjTempo({
    playerController,
    deckA,
    deckB,
    deckAPlaying: session.status === "playing",
    deckBPlaying,
    setDeckBStartedAt,
  });
  const waveformA = djTempo.waveformA;
  const waveformB = djTempo.waveformB;
  const [trimA, setTrimA] = useState(1);
  const [trimB, setTrimB] = useState(1);
  const [transitionSec, setTransitionSec] = useState(DEFAULT_TRANSITION_SEC);
  const [isMixing, setIsMixing] = useState(false);
  const queue = useStableQueue();
  const canMix = Boolean(deckB) && !isMixing;

  // The output stream gets reopened when a different device is chosen or the OS default moves, and
  // that empties both decks. Deck A is reloaded by whoever reopened it; Deck B is only ever
  // loaded by this component, so it has to put itself back: re-cue it, re-send the mixer levels
  // (a fresh deck starts without them) — and start it again if it was playing, or the reopen
  // reads as Deck B randomly going quiet. A ref, not state: these subscriptions must not be torn
  // down and re-added on every render just to see the latest Deck B.
  const deckBRef = useRef({
    deckB,
    deckBPlaying,
    deckBPosition,
    deckBDuration,
    deckMixVolumes,
    playerController,
    reapplyTempos: djTempo.reapplyTempos,
    startedAtFor: djTempo.startedAtFor,
  });
  deckBRef.current = {
    deckB,
    deckBPlaying,
    deckBPosition,
    deckBDuration,
    deckMixVolumes,
    playerController,
    reapplyTempos: djTempo.reapplyTempos,
    startedAtFor: djTempo.startedAtFor,
  };
  useEffect(() => {
    const onReset = () => {
      const { deckB: current, deckBPlaying: wasPlaying, deckMixVolumes: volumes, playerController: controller, reapplyTempos, startedAtFor } = deckBRef.current;
      setDeckBPlaying(false);
      setDeckBStartedAt(null);
      setDeckBPosition(0);
      if (!current) return;
      void controller.cueTrack(current).then((ready) => {
        if (!ready) return;
        setDeckBDuration(controller.getCuedDuration(current));
        void controller.setDjDeckVolumes(volumes[0], volumes[1]);
        reapplyTempos();
        // The reopen created a fresh, paused deck: a Deck B that was playing has to be started
        // again, not just re-cued.
        if (!wasPlaying) return;
        void controller.playCuedTrack(current, volumes[1]).then((started) => {
          if (!started) return;
          setDeckBPlaying(true);
          setDeckBStartedAt(startedAtFor(0));
        });
      });
    };
    window.addEventListener(OUTPUT_RESET_EVENT, onReset);
    return () => window.removeEventListener(OUTPUT_RESET_EVENT, onReset);
  }, []);

  /*
   * Rust now reports when the *standby* deck's sink runs dry. Only the active deck was watched
   * before, so a Deck B stream that died mid-play went silently quiet while still shown as
   * playing. A deck that reached the end of its track just stops; one that died early is re-cued
   * and resumed once — a persistently dead URL fails the cue's health probe, which arrives here
   * as not-ready and simply leaves the deck marked stopped.
   */
  const standbyRetryRef = useRef({ trackId: null as string | null, count: 0 });
  useEffect(() => {
    const onStandbyEnded = (event: Event) => {
      const detail = (event as CustomEvent<StandbyEndedDetail>).detail;
      const { deckB: current, deckBPlaying: wasPlaying, deckBDuration: duration, deckMixVolumes: volumes, playerController: controller, reapplyTempos, startedAtFor } = deckBRef.current;
      if (!current || !detail || detail.trackId !== current.id) return;
      const endedAt = detail.positionSec;
      const total = detail.durationSec > 0 ? detail.durationSec : duration;
      const diedEarly = total > 0 && total - endedAt > 5;
      if (!wasPlaying || !diedEarly) {
        setDeckBPlaying(false);
        setDeckBStartedAt(null);
        return;
      }
      if (standbyRetryRef.current.trackId !== current.id) {
        standbyRetryRef.current = { trackId: current.id, count: 0 };
      }
      if (standbyRetryRef.current.count >= 1) {
        setDeckBPlaying(false);
        setDeckBStartedAt(null);
        return;
      }
      standbyRetryRef.current.count += 1;
      setDeckBPlaying(false);
      setDeckBStartedAt(null);
      void controller.cueTrack(current).then((ready) => {
        if (!ready) return;
        setDeckBDuration(controller.getCuedDuration(current));
        void controller.setDjDeckVolumes(volumes[0], volumes[1]);
        reapplyTempos();
        void controller.seekCuedTrack(current, endedAt).then(() => {
          void controller.playCuedTrack(current, volumes[1]).then((started) => {
            if (!started) return;
            setDeckBPosition(endedAt);
            setDeckBPlaying(true);
            setDeckBStartedAt(startedAtFor(endedAt));
          });
        });
      });
    };
    window.addEventListener(STANDBY_ENDED_EVENT, onStandbyEnded);
    return () => window.removeEventListener(STANDBY_ENDED_EVENT, onStandbyEnded);
  }, []);

  // mixAtoB awaits the whole native fade (and then a short ease) before it touches the mixer
  // again. If DJ Mode is closed in that window the unmount cleanup has already restored the
  // engine to (1, 0); letting the rest of the mix run would then re-apply the DJ levels to a
  // player that is no longer in DJ Mode.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  // Set synchronously so a fast slider drag cannot start Deck B several times before the first
  // playCuedTrack resolves and flips deckBPlaying.
  const deckBStartingRef = useRef(false);

  /*
   * Who started each deck's current playback: the crossfader ("xfader") or the deck's own play
   * button ("manual"). The crossfader only ever pauses a deck it started itself, so a deck you
   * started by hand keeps playing wherever the fader goes, and the play buttons keep their plain
   * toggle behaviour. The origins are cleared whenever that deck stops or gets a new track.
   */
  const deckAOriginRef = useRef<"manual" | "xfader" | null>(null);
  const deckBOriginRef = useRef<"manual" | "xfader" | null>(null);
  useEffect(() => {
    if (!deckBPlaying) deckBOriginRef.current = null;
  }, [deckBPlaying]);
  useEffect(() => {
    deckAOriginRef.current = null;
  }, [deckA?.id]);
  useEffect(() => {
    if (session.status !== "playing") deckAOriginRef.current = null;
  }, [session.status]);

  // Tell the controller that this DJ surface owns a live standby deck. This prevents a normal
  // browse/search track change from tearing Deck B down while Split Mode remains open.
  const cleanupRef = useRef({ deckB, deckBPlaying, playerController });
  cleanupRef.current = { deckB, deckBPlaying, playerController };
  useEffect(() => {
    playerController.setDjDeckActive(true);
    return () => {
      const {
        deckB: exitingDeckB,
        deckBPlaying: exitingDeckBPlaying,
        playerController: exitingController,
      } = cleanupRef.current;
      exitingController.setDjDeckActive(false);
      if (exitingDeckBPlaying && exitingDeckB) {
        void exitingController.pauseCuedTrack(exitingDeckB);
      }
      void exitingController.setDjDeckVolumes(1, 0);
      // The faders are a DJ Mode thing: leaving must not leave the player running fast or slow.
      void exitingController.setDjDeckTempos(1, 1);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playerController]);

  // Start with a known mixer state whenever DJ/Split Mode mounts.
  useEffect(() => {
    setDeckMixVolumes([1, 0]);
    void playerController.setDjDeckVolumes(1, 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playerController]);

  /*
   * The decoded length out of the analysis is the most truthful duration there is — container
   * metadata can be missing, or off by seconds when a file's tag was never written properly — so it
   * comes first in each deck's chain. The tag's duration used to lead, and a file that under-reports
   * its own length then drew a timeline that ended before the audio did: the song played on past
   * the end of its own waveform. The tag is the last resort now, not the first answer.
   */
  const durationA = waveformA.durationSec || playerController.getDuration() || deckA?.durationSec || 0;
  const durationB = waveformB.durationSec || deckBDuration || deckB?.durationSec || 0;

  // The player store intentionally does not emit on every audio sample, so the DJ surface
  // keeps its own lightweight visual clock while the real audio engine remains the source of truth.
  useEffect(() => {
    if (session.status !== "playing") {
      setDeckAPosition(session.positionSec);
      return;
    }
    // Commit-gated like the seek bar: skip the setState unless the position moved 0.2 s, so
    // the 10 Hz clock cannot re-render the deck faster than the playhead visibly moves.
    const tick = () =>
      setDeckAPosition((previous) => {
        const next = Math.max(0, playerController.getCurrentTime());
        return Math.abs(next - previous) >= 0.2 ? next : previous;
      });
    tick();
    // 100ms: one waveform pixel is roughly a third of a second of a normal-length track, so a
    // faster clock only re-rendered the deck without moving anything a person could see.
    const timer = window.setInterval(tick, DECK_CLOCK_MS);
    return () => window.clearInterval(timer);
  }, [session.status, session.positionSec, playerController, deckA?.id]);

  // Keep Deck A tied to the real player session. This is deliberately derived from session
  // rather than copied into local state, so loading a song anywhere in Zuno immediately updates
  // the DJ deck.
  useEffect(() => {
    // Deck B refills itself only when empty — never because it holds the same track as
    // Deck A, since the same song on both decks is a deliberate load, not a conflict.
    if (!deckB) {
      const replacement = queue.find((track) => track.id !== deckA?.id) ?? null;
      setDeckB(replacement);
      setDeckBPlaying(false);
      setDeckBDuration(0);
      setDeckBPosition(0);
      setDeckBStartedAt(null);
    }
  }, [deckA?.id, queue, deckB]);

  // Deck B has its own visual clock. Rust owns the actual audio clock; this clock is only for
  // showing the prepared standby deck while it plays simultaneously.
  useEffect(() => {
    if (!deckBPlaying || !deckBStartedAt || !durationB) return;
    const timer = window.setInterval(() => {
      const elapsed = ((Date.now() - deckBStartedAt) / 1000) * djTempo.deckBRateRef.current;
      const next = Math.min(durationB, elapsed);
      // Commit-gated like the deck A clock: skip the setState unless the position moved 0.2 s.
      setDeckBPosition((previous) => (Math.abs(next - previous) >= 0.2 ? next : previous));
      if (elapsed >= durationB) {
        setDeckBPosition(durationB);
        setDeckBPlaying(false);
        setDeckBStartedAt(null);
      }
    }, DECK_CLOCK_MS);
    return () => window.clearInterval(timer);
  }, [deckBPlaying, deckBStartedAt, durationB]);

  // Hot cues belong to the track, not the deck slot. Clear them whenever a different
  // track is loaded so cue points from the previous song cannot be reused accidentally.
  useEffect(() => {
    setHotCuesA([null, null, null, null]);
  }, [deckA?.id]);

  useEffect(() => {
    setHotCuesB([null, null, null, null]);
  }, [deckB?.id]);

  // Prepare Deck B whenever the selection changes.
  useEffect(() => {
    if (!deckB) return;
    setDeckBPosition(0);
    setDeckBStartedAt(null);
    setDeckBPlaying(false);
    setDeckBDuration(deckB.durationSec || 0);
    void playerController.cueTrack(deckB).then((ready) => {
      if (!ready) return;
      setDeckBDuration(playerController.getCuedDuration(deckB));
      // A freshly loaded deck starts at its own speed; tell it where the fader is.
      djTempo.reapplyTempos();
    });
  }, [deckB, playerController, djTempo.reapplyTempos]);

  // Mixxx-derived crossfade curve (see xfadeGains above), then each deck's own trim knob on
  // top. Trim is a client-side gain multiplier — the native engine only exposes one volume per
  // deck, so "TRIM" is exactly that volume scaled before it is sent down, the same way a real
  // mixer channel gain sits upstream of the crossfader.
  const deckVolumes = (normalized: number): [number, number] => {
    const [gainA, gainB] = xfadeGains(normalized);
    return [
      Math.max(0, Math.min(1, gainA * trimA)),
      Math.max(0, Math.min(1, gainB * trimB)),
    ];
  };

  const applyCrossfader = (value: number) => {
    if (isMixing) return;
    const normalized = Math.max(0, Math.min(100, value)) / 100;
    setCrossfader(value);
    const [volumeA, volumeB] = deckVolumes(normalized);
    setDeckMixVolumes([volumeA, volumeB]);
    void playerController.setDjDeckVolumes(volumeA, volumeB);

    /*
     * Like a professional DJ app, moving the fader toward a silent prepared deck starts that
     * deck: any position off full-A gives Deck B gain and starts it, any position off full-B gives
     * Deck A gain and starts it. A deck that is already playing — however it got there — is left
     * alone, and each crossfader start is tagged so only those starts get paused again below.
     */
    if (deckB && normalized > 0 && !deckBPlaying && !deckBStartingRef.current) {
      deckBStartingRef.current = true;
      deckBOriginRef.current = "xfader";
      void playerController.playCuedTrack(deckB, volumeB).then((started) => {
        if (!started) return;
        setDeckBPlaying(true);
        setDeckBStartedAt(djTempo.startedAtFor(deckBPosition));
        // A fast drag can reach full-A before the start resolves; never let B play into that.
        if (normalized === 0) {
          void playerController.pauseCuedTrack(deckB).then((paused) => {
            if (paused) {
              setDeckBPlaying(false);
              setDeckBStartedAt(null);
            }
          });
        }
      }).finally(() => {
        deckBStartingRef.current = false;
      });
    }
    if (deckA && normalized < 1 && session.status !== "playing") {
      deckAOriginRef.current = "xfader";
      void playerController.playDjActive().then((started) => {
        if (!started) return;
        // Keep the engine at the fader's levels, the same as a manual Deck A start does.
        void playerController.setDjDeckVolumes(volumeA, volumeB);
        if (normalized === 1) void playerController.pauseDjActive();
      });
    }

    /*
     * Returning the fader fully to a deck pauses the other one — but only when the crossfader
     * itself started it. A deck running from its own play button (or started anywhere else) is
     * never touched here, so manual play is never overridden.
     */
    if (normalized === 0 && deckB && deckBPlaying && deckBOriginRef.current === "xfader") {
      void playerController.pauseCuedTrack(deckB).then((paused) => {
        if (!paused) return;
        setDeckBPlaying(false);
        setDeckBStartedAt(null);
      });
    }
    if (normalized === 1 && session.status === "playing" && deckAOriginRef.current === "xfader") {
      void playerController.pauseDjActive();
    }
  };

  // Trim knobs re-apply the current crossfader position immediately, so nudging a knob is
  // audible right away instead of waiting for the next crossfader move.
  const applyTrim = (side: "A" | "B", value: number) => {
    const clamped = Math.max(MIN_TRIM, Math.min(MAX_TRIM, value));
    if (isMixing) {
      if (side === "A") setTrimA(clamped); else setTrimB(clamped);
      return;
    }
    if (side === "A") setTrimA(clamped); else setTrimB(clamped);
    const [xfadeA, xfadeB] = xfadeGains(crossfader / 100);
    const volumeA = Math.max(0, Math.min(1, xfadeA * (side === "A" ? clamped : trimA)));
    const volumeB = Math.max(0, Math.min(1, xfadeB * (side === "B" ? clamped : trimB)));
    setDeckMixVolumes([volumeA, volumeB]);
    void playerController.setDjDeckVolumes(volumeA, volumeB);
  };

  const playA = async () => {
    // Pausing the outgoing deck mid-fade would leave the native crossfade ramping into silence.
    if (isMixing) return;
    if (session.status === "playing") {
      await playerController.pauseDjActive();
      // The status effect clears the origin once playback actually stops.
      return;
    }
    const started = await playerController.playDjActive();
    if (started) {
      // A play-button start is manual: the crossfader must never pause this deck at full-B.
      deckAOriginRef.current = "manual";
      // Preserve Deck B's live level when a replacement Deck A track is started.
      const [volumeA, volumeB] = deckMixVolumes;
      void playerController.setDjDeckVolumes(volumeA, volumeB);
    }
  };

  /*
   * The crossfader's levels live here, in `deckMixVolumes`; the engine only knows them because
   * they were sent. A track that starts on Deck A by any other route — the browse pane in Split
   * Mode, the queue list, the media keys, or playback moving on by itself — is loaded at the
   * engine's own full volume, ignoring the crossfader, so it blares over Deck B while the
   * crossfader says otherwise. Then the first pause/play re-sends the real levels and the deck
   * suddenly goes quiet until the crossfader is touched, which reads as Deck A breaking.
   * Re-sending whenever a track starts keeps the engine and the crossfader saying the same
   * thing. Not during a mix: the native fade owns the levels until it finishes.
   */
  useEffect(() => {
    if (isMixing || session.status !== "playing") return;
    void playerController.setDjDeckVolumes(deckMixVolumes[0], deckMixVolumes[1]);
    // Keyed on the track and on playback starting, not on deckMixVolumes: the crossfader and
    // trim handlers already send their own levels, and re-sending on every drag step would
    // just double each one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deckA?.id, session.status === "playing"]);

  const playB = async () => {
    if (!deckB || isMixing) return;
    if (deckBPlaying) {
      const paused = await playerController.pauseCuedTrack(deckB);
      if (paused) {
        setDeckBPlaying(false);
        setDeckBStartedAt(null);
      }
      return;
    }
    const [, volumeB] = deckVolumes(crossfader / 100);
    setDeckMixVolumes((current) => [current[0], volumeB]);
    const started = await playerController.playCuedTrack(deckB, volumeB);
    if (started) {
      // A play-button start is manual: the crossfader must never pause this deck at full-A.
      deckBOriginRef.current = "manual";
      setDeckBPlaying(true);
      setDeckBStartedAt(djTempo.startedAtFor(deckBPosition));
    }
  };

  const setCue = (side: "A" | "B", index: number) => {
    // `session.positionSec` is a snapshot taken when the session was last exported, which is
    // not on every audio sample, so a cue set mid-song landed wherever playback last emitted.
    const time = side === "A" ? Math.max(0, playerController.getCurrentTime()) : deckBPosition;
    const setter = side === "A" ? setHotCuesA : setHotCuesB;
    setter((current) => current.map((value, i) => i === index ? (value == null ? time : null) : value));
  };

  // Stable identities: these are handed to memoised lists, and a new function every render
  // would make every row re-render along with the deck clock.
  const selectDeckB = useCallback((track: Track) => {
    // Loading a track onto Deck B must never move the crossfader or change Deck A's level.
    // The two decks are independent: the crossfader is the only control that changes their mix.
    setDeckB(track);
  }, []);
  const loadOnDeckA = useCallback((track: Track) => {
    void playerController.loadTrack(track, true);
    setDeckAPosition(0);
  }, [playerController]);
  // The same track may be loaded on both decks — that is a deliberate load, not a mistake —
  // so Deck B accepts any row, including Deck A's own.
  const loadOnDeckB = useCallback((track: Track) => {
    selectDeckB(track);
  }, [selectDeckB]);

  /**
   * "Add music from my PC": the OS file dialog picks audio files (or folders), the Rust scanner
   * reads their tags — the same `local_audio_scan` the local playlists use, which is Mixxx's
   * library-import step — and the resulting local tracks go straight onto the queue this panel
   * shows, ready to load on a deck with A / B or drag there.
   */
  const handleAddLocalFiles = useCallback(async () => {
    const selected = await openDialog({
      title: "Add music from your PC",
      multiple: true,
      directory: false,
      filters: [
        {
          name: "Audio files",
          // Mirrors `is_local_audio_file` on the Rust side.
          extensions: ["mp3", "m4a", "mp4", "aac", "flac", "wav", "ogg", "oga", "opus", "webm"],
        },
      ],
    });
    if (!selected) return;
    const paths = Array.isArray(selected) ? selected : [selected];
    if (!paths.length) return;
    const tracks = await scanLocalAudioPaths(paths);
    if (!tracks.length) return;
    playerController.addTracksToQueue(tracks);
  }, [playerController]);

  /**
   * OS files, browser links and in-app drags dropped onto the queue panel are imported by
   * `importDropDataTransfer` (see the DjQueue handlers) — the same scan/resolve-and-queue
   * paths as "Add from PC" and the search box.
   */

  /** A queue row's trash button: drop the track at this index from the queue. */
  const handleRemoveFromQueue = useCallback(
    (index: number) => {
      playerController.removeFromQueueAt(index);
    },
    [playerController],
  );

  /**
   * The headline DJ move: hand playback from the active deck straight to the cued Deck B over
   * `transitionSec`, using the real native crossfade rather than the manual crossfader slider.
   * On success Deck B becomes the new active track (the engine swaps deck ownership), so we
   * clear the standby side and let the effect above refill it from the queue.
   */
  const mixAtoB = async () => {
    if (!deckB || isMixing) return;
    setIsMixing(true);
    try {
      const mixed = await playerController.mixToTrack(deckB, transitionSec * 1000);
      if (mixed) {
        // mixToTrack resolves as soon as Rust starts the fade. Stay locked until it finishes,
        // or a crossfader/trim move mid-fade fights the native ramp.
        await new Promise((resolve) => window.setTimeout(resolve, transitionSec * 1000 + 150));
        if (!mountedRef.current) return;
        // The promoted track keeps the trim it had as Deck B, not whatever the previous Deck A
        // happened to be set to — trim is a property of the track's own level, not of which
        // visual slot it's drawn in, and the engine's "A"/"B" already followed the promotion on
        // its own (setDjDeckVolumes always means "whichever slot is active right now"). Landing
        // on hard (1, 0) here would silently drop trim entirely the moment a mix finishes.
        const promotedVolumeA = Math.max(0, Math.min(1, trimB));
        setTrimA(trimB);
        setTrimB(1);
        // The native fade always lands the incoming deck at full output level. Dropping straight
        // to the trimmed level from there is an audible step, so ease down over ~240ms instead.
        if (promotedVolumeA < 0.999) {
          const steps = 8;
          for (let step = 1; step <= steps; step += 1) {
            const level = 1 + (promotedVolumeA - 1) * (step / steps);
            void playerController.setDjDeckVolumes(level, 0);
            await new Promise((resolve) => window.setTimeout(resolve, 30));
            if (!mountedRef.current) return;
          }
        }
        setDeckMixVolumes([promotedVolumeA, 0]);
        void playerController.setDjDeckVolumes(promotedVolumeA, 0);
        setCrossfader(0);
        setDeckB(null);
        setDeckBPlaying(false);
        setDeckBDuration(0);
        setDeckBPosition(0);
        setDeckBStartedAt(null);
        setHotCuesB([null, null, null, null]);
        setHotCuesA([null, null, null, null]);
      }
    } finally {
      setIsMixing(false);
    }
  };

  return (
    <div className="@container/djmode flex h-full min-h-0 flex-col overflow-hidden rounded-2xl bg-background text-foreground">
      <header className="flex shrink-0 items-center justify-between border-b border-white/5 px-5 py-3">
        <div>
          <div className="text-[10px] font-bold tracking-[0.28em] text-primary">ZUNO DJ</div>
          <div className="text-xs text-muted-foreground">Two-deck performance mode</div>
        </div>
        <button type="button" onClick={onClose} className="rounded-lg bg-white/5 px-3 py-2 text-xs hover:bg-white/10">Exit DJ</button>
      </header>

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto p-4">
        {/* Wide layout: the queue as its own leftmost quarter beside the decks, decks + mixer
            taking the right three quarters — in Split Mode that room is the extra space the
            DJ half gained, since the half itself is 3/4 of the window. Narrow: queue stacks
            last, under the decks. */}
        <div className="flex min-h-0 flex-col gap-4 @3xl/djmode:min-h-full @3xl/djmode:flex-row">
          {/* The queue: its own leftmost quarter beside the decks, full height when wide. */}
          <div className="order-last flex min-h-0 min-w-0 flex-1 @3xl/djmode:order-first @3xl/djmode:w-1/4 @3xl/djmode:flex-none @3xl/djmode:shrink-0">
            <DjQueue
              deckAId={deckA?.id ?? null}
              deckBId={deckB?.id ?? null}
              playing={session.status === "playing"}
              scrollRef={scrollRef}
              onLoadA={loadOnDeckA}
              onLoadB={loadOnDeckB}
              onDragTarget={setDragTarget}
              onAddLocalFiles={handleAddLocalFiles}
              onRemove={handleRemoveFromQueue}
            />
          </div>

          <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4">
            <div className="flex min-h-0 flex-col gap-4 @3xl/djmode:flex-row">
          <Deck
            side="A"
            track={deckA}
            position={deckAPosition}
            getPositionSec={() =>
              session.status === "playing" ? Math.max(0, playerController.getCurrentTime()) : session.positionSec
            }
            duration={durationA}
            playing={session.status === "playing"}
            trim={trimA}
            peaks={waveformA.peaks}
            spectral={waveformA.spectral}
            waveformStatus={waveformA.status}
            locked={isMixing}
            onPlay={() => void playA()}
            onCue={() => void playerController.seekTo(hotCuesA[0] ?? 0)}
            onSeek={(value) => void playerController.seekTo(value)}
            onHotCue={(i) => setCue("A", i)}
            onTrim={(value) => applyTrim("A", value)}
            hotCues={hotCuesA}
            dragState={dragTarget}
            grid={djTempo.gridFor(waveformA, djTempo.bpmA)}
            zoom={waveformZoom}
            onZoomChange={setWaveformZoom}
            tempo={djTempo.tempoView("A")}
            tempoActions={djTempo.tempoActions("A")}
          />
          <Deck
            side="B"
            track={deckB}
            position={deckBPosition}
            getPositionSec={() =>
              deckBPlaying && deckBStartedAt
                ? Math.min(durationB, ((Date.now() - deckBStartedAt) / 1000) * djTempo.deckBRateRef.current)
                : deckBPosition
            }
            duration={durationB}
            playing={deckBPlaying}
            trim={trimB}
            peaks={waveformB.peaks}
            spectral={waveformB.spectral}
            waveformStatus={waveformB.status}
            locked={isMixing}
            onPlay={() => void playB()}
            onCue={() => {
              if (!deckB) return;
              const time = hotCuesB[0] ?? 0;
              setDeckBPosition(time);
              void playerController.seekCuedTrack(deckB, time);
              if (deckBPlaying) setDeckBStartedAt(djTempo.startedAtFor(time));
            }}
            onSeek={(value) => {
              setDeckBPosition(value);
              if (deckB) {
                void playerController.seekCuedTrack(deckB, value);
                if (deckBPlaying) setDeckBStartedAt(djTempo.startedAtFor(value));
                const [volumeA, volumeB] = deckVolumes(crossfader / 100);
                setDeckMixVolumes([volumeA, volumeB]);
                void playerController.setDjDeckVolumes(volumeA, volumeB);
              }
            }}
            onHotCue={(i) => setCue("B", i)}
            onTrim={(value) => applyTrim("B", value)}
            hotCues={hotCuesB}
            dragState={dragTarget}
            grid={djTempo.gridFor(waveformB, djTempo.bpmB)}
            zoom={waveformZoom}
            onZoomChange={setWaveformZoom}
            tempo={djTempo.tempoView("B")}
            tempoActions={djTempo.tempoActions("B")}
          />
            </div>

            {/* The mixer sits under the decks. Wide: narrower than the decks row above it,
                centered in the right column. Narrow: full width, as before. */}
            <div className="min-w-0 rounded-2xl bg-card/60 p-4 @3xl/djmode:mx-auto @3xl/djmode:w-3/5">
            <div className="mb-2 flex items-start justify-between gap-3">
              <div>
                <div className="text-xs font-bold tracking-widest">MIXER</div>
                <div className="text-[10px] text-muted-foreground">A ← Crossfader → B</div>
              </div>
              <div className="shrink-0 rounded-xl bg-white/5 px-3 py-1.5 text-center">
                <div className="text-[10px] font-bold tracking-widest text-muted-foreground">CROSSFADER</div>
                <div className="text-lg font-bold tabular-nums">{Math.round(crossfader)}%</div>
              </div>
            </div>
            <input
              aria-label="Crossfader"
              type="range"
              min={0}
              max={100}
              value={crossfader}
              disabled={isMixing}
              onChange={(event) => applyCrossfader(Number(event.target.value))}
              className="w-full accent-[var(--color-primary)]"
            />
            <div className="mt-1 flex justify-between text-[9px] font-bold text-muted-foreground">
              <span>DECK A</span><span>CENTER MIX</span><span>DECK B</span>
            </div>
            {(() => {
              const keyA = djTempo.tempoView("A").effectiveKey;
              const keyB = djTempo.tempoView("B").effectiveKey;
              const relation = djTempo.keyRelationAB;
              if (!keyA || !keyB || !relation) return null;
              return (
                <div
                  title={`The two decks' keys on the Camelot wheel: ${keyRelationLabel(relation)}`}
                  className={cn(
                    "mt-2 rounded-lg px-2 py-1 text-[10px] font-bold tabular-nums",
                    relation === "clash" ? "bg-red-500/15 text-red-400" : "bg-primary/10 text-primary",
                  )}
                >
                  {keyNoteLabel(keyA) ?? keyA} → {keyNoteLabel(keyB) ?? keyB} · {keyRelationLabel(relation)}
                </div>
              );
            })()}

            <div className="mt-3 flex items-center gap-3 border-t border-white/5 pt-3">
              <button
                type="button"
                onClick={() => void mixAtoB()}
                disabled={!canMix}
                className={cn(
                  "flex shrink-0 items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-bold tracking-wide",
                  canMix
                    ? "bg-primary text-primary-foreground shadow-lg shadow-primary/20 hover:bg-primary/90"
                    : "cursor-not-allowed bg-muted text-muted-foreground",
                )}
              >
                {isMixing ? "MIXING…" : "MIX A"}
                <ArrowRightIcon size={13} />
                {isMixing ? "" : "B"}
              </button>
              <label className="flex flex-1 items-center gap-2 text-[10px] font-semibold text-muted-foreground">
                <span className="shrink-0 tracking-widest">TRANSITION</span>
                <input
                  aria-label="Transition length"
                  type="range"
                  min={MIN_TRANSITION_SEC}
                  max={MAX_TRANSITION_SEC}
                  step={1}
                  value={transitionSec}
                  onChange={(event) => setTransitionSec(Number(event.target.value))}
                  disabled={isMixing}
                  className="w-full accent-[var(--color-primary)]"
                />
                <span className="w-6 shrink-0 text-right text-foreground">{transitionSec}s</span>
              </label>
            </div>
            {!deckB && (
              <p className="mt-2 text-[10px] text-muted-foreground">Load a track on Deck B to enable MIX A → B.</p>
            )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
