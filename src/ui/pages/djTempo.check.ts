/**
 * Self-check for DJ Mode's tempo maths (`npm run check`).
 *
 * The cases that matter are the ones where a plausible-looking answer is wrong: syncing a slow
 * track to a fast one by dragging the fader +100% instead of doubling, a tap tempo that one late
 * tap throws off, a BPM readout that forgets the global speed setting.
 */
export {};

import {
  DEFAULT_KEYLOCK,
  KEYLOCK_STORAGE_KEY,
  KEY_SHIFT_STORAGE_KEY,
  beatTimes,
  bucketRangeFor,
  camelotFromPc,
  camelotWheelFrom,
  clampKeyShift,
  clampPercent,
  doubleBpm,
  formatBpm,
  formatPercent,
  halveBpm,
  heardBpm,
  keyNoteLabel,
  keyRelation,
  keyShiftBetween,
  keyShiftOf,
  parseBpmOverrides,
  parseCamelot,
  parseKeyShift,
  parseKeylock,
  registerTap,
  resolveBpm,
  serializeBpmOverrides,
  serializeKeyShift,
  serializeKeylock,
  shiftCamelot,
  snapPercent,
  syncPercent,
  tempoRatio,
  warmthBand,
} from "./djTempo";

function check(condition: boolean, message: string): void {
  if (!condition) throw new Error(`FAILED: ${message}`);
}
function near(actual: number, expected: number, tolerance: number, message: string): void {
  check(Math.abs(actual - expected) <= tolerance, `${message}: expected ${expected}, got ${actual}`);
}

// --- the fader and what is heard ---------------------------------------------------------------
near(tempoRatio(0), 1, 1e-12, "no offset is unity");
near(tempoRatio(5), 1.05, 1e-12, "+5% is 1.05");
near(tempoRatio(-8), 0.92, 1e-12, "-8% is 0.92");
near(clampPercent(20, 8), 8, 0, "clamps above the range");
near(clampPercent(-20, 8), -8, 0, "clamps below the range");
near(heardBpm(120, 5), 126, 1e-9, "+5% on 120 is 126");
near(heardBpm(120, 5, 1.25), 157.5, 1e-9, "the global speed setting multiplies with the fader");

// --- measured vs set by hand -------------------------------------------------------------------
check(resolveBpm(128, undefined) === 128, "the measurement is used when nothing was set");
check(resolveBpm(128, 64) === 64, "a BPM set by hand wins over the measurement");
check(resolveBpm(null, 90) === 90, "a BPM set by hand fills in when nothing was measured");
check(resolveBpm(null, undefined) === null, "nothing measured and nothing set is nothing");
near(halveBpm(174), 87, 0, "halves");
near(doubleBpm(87), 174, 0, "doubles");
near(halveBpm(50), 50, 0, "does not halve into a nonsense tempo");
near(doubleBpm(200), 200, 0, "does not double into a nonsense tempo");

// --- sync ---------------------------------------------------------------------------------------
const close = syncPercent(128, 126, 8);
check(close !== null && close.multiple === 1, "128 -> 126 matches directly");
near(close!.percent, (126 / 128 - 1) * 100, 1e-9, "128 -> 126 is about -1.56%");
check(close!.inRange, "a small move is in range");

const slow = syncPercent(70, 140, 8);
check(slow !== null && slow.multiple === 0.5, "70 against 140 matches at half the target, not by moving the fader 100%");
near(slow!.percent, 0, 1e-9, "70 against 140 needs no move at all");

const fast = syncPercent(174, 87, 8);
check(fast !== null && fast.multiple === 2, "174 against 87 matches at double the target");
near(fast!.percent, 0, 1e-9, "174 against 87 needs no move at all");

const far = syncPercent(100, 128, 8);
check(far !== null && !far.inRange, "100 -> 128 is out of an 8% range");
near(far!.percent, 8, 1e-9, "out of range gives the nearest the fader can reach");
const wide = syncPercent(100, 128, 50);
check(wide !== null && wide.inRange, "the same sync is in range on +-50%");
near(wide!.percent, 28, 1e-9, "100 -> 128 is +28%");

const withGlobal = syncPercent(120, 120, 50, 1.25);
near(withGlobal!.percent, -20, 1e-9, "a deck already running 1.25x is slowed to meet the other");
check(withGlobal!.inRange, "-20% is in range on +-50%");
const withGlobalNarrow = syncPercent(120, 120, 8, 1.25);
near(withGlobalNarrow!.percent, -8, 1e-9, "on +-8% the same sync stops at the end of the fader");
check(!withGlobalNarrow!.inRange, "and says it could not get there");
check(syncPercent(0, 120, 8) === null && syncPercent(120, 0, 8) === null, "no BPM, no sync");

// --- tap tempo ----------------------------------------------------------------------------------
let tap = registerTap([], 1000);
check(tap.bpm === null, "one tap says nothing");
tap = registerTap(tap.taps, 1500);
check(tap.bpm === null, "two taps say nothing");
tap = registerTap(tap.taps, 2000);
near(tap.bpm ?? 0, 120, 0.01, "taps 500 ms apart are 120 BPM");
tap = registerTap(tap.taps, 2500);
tap = registerTap(tap.taps, 3000);
near(tap.bpm ?? 0, 120, 0.01, "stays at 120 as the taps continue");
const wobble = registerTap(tap.taps, 3540);
// 40 ms late, spread across five gaps, is 8 ms per gap: 1.6%, i.e. 118.1. A per-gap average would
// have read the late gap as 108 and the next as 140.
near(wobble.bpm ?? 0, 120, 2.5, "one tap 40 ms late moves it by under two BPM");
const restarted = registerTap(wobble.taps, 3540 + 2500);
check(restarted.taps.length === 1 && restarted.bpm === null, "a pause of over two seconds starts a fresh count");
let long: number[] = [];
for (let i = 0; i < 20; i += 1) long = registerTap(long, i * 400).taps;
check(long.length === 8, "only the last eight taps are kept");
// The two-second reset means the slowest reachable tempo is 30 BPM; just inside it still counts.
let slowTaps = registerTap([], 0);
slowTaps = registerTap(slowTaps.taps, 1900);
slowTaps = registerTap(slowTaps.taps, 3800);
near(slowTaps.bpm ?? 0, 31.6, 0.05, "taps 1.9 s apart are a slow but real 31.6 BPM");
// Mashing the pad far faster than any music is a double-tap bounce, not a tempo.
let mashed = registerTap([], 0);
mashed = registerTap(mashed.taps, 100);
mashed = registerTap(mashed.taps, 200);
check(mashed.bpm === null, "taps 100 ms apart (600 BPM) are not offered as a tempo");

// --- the beat grid ------------------------------------------------------------------------------
const grid = beatTimes(0.25, 120, 10);
near(grid[0], 0.25, 0, "the grid starts at the first beat");
near(grid[1] - grid[0], 0.5, 1e-9, "120 BPM is a beat every half second");
check(grid.length === 20, "twenty beats fit in ten seconds from 0.25");
check(beatTimes(0, 0, 10).length === 0, "no grid without a tempo");
check(beatTimes(0, 128, 100000, 50).length === 50, "the grid is bounded");

// --- display ------------------------------------------------------------------------------------
check(formatBpm(127.96) === "128.0", "BPM shows one decimal");
check(formatBpm(null) === "—", "no BPM shows a dash");
check(formatPercent(1.234) === "+1.2%", "positive percent is signed");
check(formatPercent(-3) === "-3.0%", "negative percent keeps its sign");
check(formatPercent(0.01) === "0.0%", "a hair off zero reads as zero, not +0.0%");
check(formatPercent(-0.02) === "0.0%", "and not -0.0%");

// --- saved overrides ----------------------------------------------------------------------------
check(Object.keys(parseBpmOverrides(null)).length === 0, "nothing saved is nothing");
check(Object.keys(parseBpmOverrides("not json")).length === 0, "corrupt storage is ignored, not thrown");
check(Object.keys(parseBpmOverrides("[1,2]")).length === 0, "an array is not an override map");
const parsed = parseBpmOverrides('{"a":128,"b":"fast","c":5,"d":999,"e":null}');
check(parsed.a === 128 && Object.keys(parsed).length === 1, "only plausible numeric BPMs survive");
const many: Record<string, number> = {};
for (let i = 0; i < 700; i += 1) many[`t${i}`] = 100 + (i % 50);
const kept = parseBpmOverrides(serializeBpmOverrides(many));
check(Object.keys(kept).length === 500, "saved overrides are bounded");
check("t699" in kept && !("t0" in kept), "the most recent overrides are the ones kept");

// --- keylock ------------------------------------------------------------------------------------
check(KEYLOCK_STORAGE_KEY === "zuno.dj.keylock", "the keylock switches have their own storage key");
check(parseKeylock(null).every(Boolean) && DEFAULT_KEYLOCK.every(Boolean), "nothing saved means keylock on, like Mixxx");
check(parseKeylock("not json").every(Boolean), "corrupt storage is ignored, not thrown");
check(parseKeylock("[1,2]").every(Boolean), "an array is not a switch map");
const switches = parseKeylock('{"A":false,"B":true}');
check(switches[0] === false && switches[1] === true, "each deck's switch is read on its own");
const roundTripped = parseKeylock(serializeKeylock([false, true]));
check(roundTripped[0] === false && roundTripped[1] === true, "the switches survive a save and a load");

// --- key detection notation and key shifts ------------------------------------------------------
check(camelotFromPc(0, true) === "8B", "C major is 8B");
check(camelotFromPc(9, false) === "8A", "A minor is 8A");
check(camelotFromPc(7, true) === "9B", "G major is 9B");
check(camelotFromPc(11, true) === "1B", "B major is 1B");
check(camelotFromPc(5, true) === "7B", "F major is 7B");
for (let pc = 0; pc < 12; pc += 1) {
  for (const major of [true, false]) {
    const label = camelotFromPc(pc, major);
    const back = parseCamelot(label);
    check(back !== null && back.pc === pc && back.major === major, `${label} parses back to pc ${pc} ${major ? "major" : "minor"}`);
  }
}
check(parseCamelot("13B") === null && parseCamelot("0A") === null && parseCamelot("8C") === null, "malformed labels parse to nothing");
check(shiftCamelot("8B", 2) === "10B", "C major shifted up two semitones is D major (10B)");
check(shiftCamelot("8A", -2) === "6A", "A minor shifted down two semitones is 6A");
check(shiftCamelot("8B", 12) === "8B", "shifting a full octave returns to the same key");
check(shiftCamelot("8B", -12) === "8B", "and down an octave too");
check(shiftCamelot("garbage", 1) === null, "a malformed label shifts to nothing");

// --- key compatibility on the wheel --------------------------------------------------------------
check(keyRelation("8B", "8B") === "same", "a key relates to itself as the same");
check(keyRelation("8B", "9B") === "fifth", "C major and G major are a fifth apart");
check(keyRelation("8A", "9A") === "fifth", "A minor and E minor too");
check(keyRelation("8B", "8A") === "relative", "C major and A minor are relative");
check(keyRelation("8B", "3B") === "clash", "C major and C# major clash");
check(keyRelation("8B", "5A") === "clash", "C major and C minor are not a wheel move");
check(keyRelation("8B", "nope") === null, "a malformed label has no relation");

// --- saved key shifts ---------------------------------------------------------------------------
check(KEY_SHIFT_STORAGE_KEY === "zuno.dj.keyShift", "the key shifts have their own storage key");
check(Object.keys(parseKeyShift(null)).length === 0, "nothing saved means no shift");
check(Object.keys(parseKeyShift("not json")).length === 0, "corrupt storage is ignored, not thrown");
check(Object.keys(parseKeyShift("[1,2]")).length === 0, "an array is not a shift map");
const clampedShifts = parseKeyShift('{"t1":99,"t2":-99}');
check(clampedShifts.t1 === 12 && clampedShifts.t2 === -12, "shifts clamp to one octave");
const shifts = parseKeyShift('{"t1":-3,"t2":7}');
check(shifts.t1 === -3 && shifts.t2 === 7, "each track's shift is read on its own");
const shiftRoundTrip = parseKeyShift(serializeKeyShift({ t1: -3, t2: 7 }));
check(shiftRoundTrip.t1 === -3 && shiftRoundTrip.t2 === 7, "the shifts survive a save and a load");
check(keyShiftOf({ t1: 5 }, "t1") === 5 && keyShiftOf({ t1: 5 }, "t2") === 0 && keyShiftOf({}, null) === 0, "a track reads its own shift, unknown tracks read zero");
check(clampKeyShift(4.6) === 5, "fractional shifts round to whole semitones");

const wheelB = camelotWheelFrom("8B");
check(wheelB !== null && wheelB.length === 12 && wheelB[0] === "8B", "the wheel from C major starts at 8B and holds 12 keys");
check(wheelB !== null && wheelB[1] === "9B", "one wheel step up from C major is G major (9B), a fifth");
check(wheelB !== null && new Set(wheelB).size === 12 && wheelB.every((k) => k.endsWith("B")), "the wheel holds each major exactly once");
check(camelotWheelFrom("8A")?.[1] === "9A", "one wheel step up from A minor is E minor (9A)");
check(camelotWheelFrom("nope") === null, "a malformed label has no wheel");

check(keyShiftBetween("8B", "10B") === 2, "C major to D major is up two semitones");
check(keyShiftBetween("8B", "9B") === -5, "C major to G major is shortest five semitones down (not seven up)");
check(keyShiftBetween("8B", "8B") === 0, "a key to itself is no shift");
check(keyShiftBetween("8A", "8B") === null, "a pitch shift cannot change mode, so major to minor has no shift");
check(keyShiftBetween("8B", "nope") === null, "a malformed target has no shift");
const wheelTarget = camelotWheelFrom("8B")?.[4];
check(wheelTarget !== undefined && shiftCamelot("8B", keyShiftBetween("8B", wheelTarget) ?? 0) === wheelTarget, "shifting along the wheel lands on the picked key");

check(snapPercent(0) === 0 && snapPercent(0.3) === 0 && snapPercent(-0.49) === 0, "the fader snaps to zero within half a percent");
check(snapPercent(0.5) === 0.5 && snapPercent(-8) === -8 && snapPercent(3.2) === 3.2, "anything beyond the snap band keeps its value");

check(keyNoteLabel("8B") === "C", "C major is shown as C");
check(keyNoteLabel("8A") === "Am", "A minor is shown as Am");
check(keyNoteLabel("3B") === "D♭", "D♭ major is written as a flat");
check(keyNoteLabel("5A") === "Cm", "C minor is shown as Cm");
check(keyNoteLabel("nope") === null, "a malformed label has no note name");
check(
  ["1B", "2B", "3B", "4B", "5B", "6B", "7B", "8B", "9B", "10B", "11B", "12B"].every(
    (label, index) => keyNoteLabel(label) === ["B", "G♭", "D♭", "A♭", "E♭", "B♭", "F", "C", "G", "D", "A", "E"][index],
  ),
  "every major reads as its note name",
);
check(
  ["1A", "2A", "3A", "4A", "5A", "6A", "7A", "8A", "9A", "10A", "11A", "12A"].every(
    (label, index) => keyNoteLabel(label) === ["A♭m", "E♭m", "B♭m", "Fm", "Cm", "Gm", "Dm", "Am", "Em", "Bm", "G♭m", "D♭m"][index],
  ),
  "every minor reads as its note name with an m",
);

check(bucketRangeFor(0, 0.01, 100, 1000).from === 0, "the first row starts at the first bucket");
check(bucketRangeFor(50, 0.01, 100, 1000).from === 500, "the middle of the track is the middle of the buckets");
check(bucketRangeFor(99.99, 0.01, 100, 1000).to <= 1000, "the last row never reads past the last bucket");
check(bucketRangeFor(0, 0.01, 100, 1000).to > bucketRangeFor(0, 0.01, 100, 1000).from, "a row always covers at least one bucket");
check(bucketRangeFor(5, 1, 0, 1000).to === 0, "a track with no length covers nothing");
const past = bucketRangeFor(120, 0.01, 100, 1000);
check(past.to >= past.from && past.to <= 1000, "a row past the end of the track still lands inside the buckets");

check(warmthBand(0, 12) === 0, "all bass is the coolest band");
check(warmthBand(255, 12) === 11, "all treble is the warmest band");
check(warmthBand(128, 12) === 6, "half treble lands in the middle of the ramp");
check(warmthBand(-10, 12) === 0 && warmthBand(999, 12) === 11, "a warmth outside the scale stays in range");
check(warmthBand(128, 1) === 0, "a single band has nowhere to go");

console.log("djTempo checks passed");
