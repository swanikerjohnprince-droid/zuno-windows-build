//! Key detection: the track's musical key from the same single decode that measures the tempo.
//!
//! A 12-bin chroma (pitch-class) profile is accumulated over the track with a small radix-2 FFT,
//! then correlated against the Krumhansl-Kessler major/minor key profiles rotated to each of the
//! 12 roots — the classic Krumhansl-Schmuckler algorithm, the same family Mixxx's key analyzer
//! uses (`src/analyzer/analyzerkey.cpp`). The best root and mode win, reported in Camelot wheel
//! notation ("8B" = C major, "8A" = A minor), because that is the notation DJ software displays.

/// FFT frame length. ~93 ms at 44.1 kHz: long enough to resolve semitones above ~55 Hz.
const FRAME: usize = 4096;
/// Hop between frames: half the frame, so windows overlap 50%.
const HOP: usize = 2048;
/// How much audio feeds the chroma profile. More buys little and costs time on long files.
const MAX_ANALYSIS_SECONDS: f64 = 120.0;
/// Lowest frequency that carries usable pitch information (A1); below it is rumble.
const MIN_HZ: f64 = 55.0;
/// Highest frequency folded into chroma; above it is mostly air and hiss.
const MAX_HZ: f64 = 5000.0;
/// Windows below this say nothing about a key.
const MIN_FRAMES: u64 = 8;

/// Krumhansl-Kessler key profiles, indexed by semitone above the tonic.
const MAJOR_PROFILE: [f32; 12] = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE: [f32; 12] = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

/// The key a track is in.
pub(crate) struct Key {
    /// Pitch class of the tonic: 0 = C .. 11 = B.
    pub(crate) pc: u8,
    pub(crate) major: bool,
    /// Pearson correlation of the winning profile, 0-1. Low means "no clear key" (speech, noise).
    pub(crate) confidence: f32,
}

impl Key {
    /// Camelot wheel label: "8B" is C major, "8A" its relative minor A minor. The wheel runs by
    /// fifths, so the tonic's position on it is its pitch class times 7 (mod 12); major keys sit
    /// at 8-12-1-7 on the clock, minors at the same numbers one letter over.
    pub(crate) fn camelot(&self) -> String {
        let mut pc = self.pc as i32;
        if !self.major {
            pc = (pc + 3).rem_euclid(12);
        }
        let fifths = (pc * 7).rem_euclid(12);
        let number = ((fifths + 7).rem_euclid(12) + 1) as u8;
        format!("{number}{}", if self.major { 'B' } else { 'A' })
    }
}

/// Accumulates a chroma profile from mono samples, one window at a time.
pub(crate) struct ChromaBuilder {
    sample_rate: u32,
    window: Vec<f32>,
    buffer: Vec<f32>,
    filled: usize,
    chroma: [f32; 12],
    frames: u64,
    seen: usize,
    cap: usize,
}

impl ChromaBuilder {
    pub(crate) fn new(sample_rate: u32) -> Self {
        let window = (0..FRAME)
            .map(|i| 0.5 * (1.0 - (2.0 * std::f32::consts::PI * i as f32 / FRAME as f32).cos()))
            .collect();
        ChromaBuilder {
            sample_rate,
            window,
            buffer: vec![0.0; FRAME],
            filled: 0,
            chroma: [0.0; 12],
            frames: 0,
            seen: 0,
            cap: (MAX_ANALYSIS_SECONDS * sample_rate as f64) as usize,
        }
    }

    /// One mono sample. Past the analysis cap the sample is ignored — the caller still has to
    /// consume the track for peaks and tempo.
    pub(crate) fn push(&mut self, sample: f32) {
        if self.seen >= self.cap {
            return;
        }
        self.seen += 1;
        self.buffer[self.filled] = sample;
        self.filled += 1;
        if self.filled == FRAME {
            self.accumulate();
            self.buffer.copy_within(HOP.., 0);
            self.filled = FRAME - HOP;
        }
    }

    fn accumulate(&mut self) {
        let mut re = vec![0.0f32; FRAME];
        let mut im = vec![0.0f32; FRAME];
        for i in 0..FRAME {
            re[i] = self.buffer[i] * self.window[i];
        }
        fft(&mut re, &mut im);
        let bin_hz = self.sample_rate as f64 / FRAME as f64;
        let max_hz = MAX_HZ.min(self.sample_rate as f64 / 2.0);
        for k in 1..FRAME / 2 {
            let freq = k as f64 * bin_hz;
            if freq < MIN_HZ || freq > max_hz {
                continue;
            }
            let mag = (re[k] * re[k] + im[k] * im[k]).sqrt();
            // Log compression, so one loud bass note cannot drown the chord above it. A4 = 440 Hz
            // is pitch class 9 (A), hence the +9.
            let pc = ((12.0 * (freq / 440.0).log2()).round() as i32 + 9).rem_euclid(12) as usize;
            self.chroma[pc] += mag.ln_1p();
        }
        self.frames += 1;
    }

    /// The best-matching key, or `None` when too little was heard to say anything.
    pub(crate) fn finish(&self) -> Option<Key> {
        if self.frames < MIN_FRAMES {
            return None;
        }
        let norm = self.chroma.iter().map(|v| v * v).sum::<f32>().sqrt();
        if norm < f32::EPSILON {
            return None;
        }
        let chroma: Vec<f32> = self.chroma.iter().map(|v| v / norm).collect();
        let mut best = (0u8, true, f32::NEG_INFINITY);
        for tonic in 0..12u8 {
            for (major, profile) in [(true, &MAJOR_PROFILE), (false, &MINOR_PROFILE)] {
                let rotated: Vec<f32> = (0..12).map(|c| profile[(c + 12 - tonic as usize) % 12]).collect();
                let score = pearson(&chroma, &rotated);
                if score > best.2 {
                    best = (tonic, major, score);
                }
            }
        }
        Some(Key {
            pc: best.0,
            major: best.1,
            confidence: best.2.clamp(0.0, 1.0),
        })
    }
}

/// Pearson correlation of two equal-length vectors.
fn pearson(a: &[f32], b: &[f32]) -> f32 {
    let n = a.len() as f32;
    let ma = a.iter().sum::<f32>() / n;
    let mb = b.iter().sum::<f32>() / n;
    let mut num = 0.0f32;
    let mut va = 0.0f32;
    let mut vb = 0.0f32;
    for i in 0..a.len() {
        let da = a[i] - ma;
        let db = b[i] - mb;
        num += da * db;
        va += da * da;
        vb += db * db;
    }
    num / (va * vb).sqrt().max(f32::EPSILON)
}

/// In-place iterative radix-2 Cooley-Tukey FFT. `re`/`im` must be a power of two.
fn fft(re: &mut [f32], im: &mut [f32]) {
    let n = re.len();
    debug_assert!(n.is_power_of_two() && im.len() == n);
    // Bit-reversal permutation.
    let mut j = 0usize;
    for i in 0..n {
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
        let mut m = n >> 1;
        while m > 0 && j & m != 0 {
            j &= !m;
            m >>= 1;
        }
        j |= m;
    }
    let mut len = 2usize;
    while len <= n {
        let angle = -2.0 * std::f32::consts::PI / len as f32;
        let (wr, wi) = (angle.cos(), angle.sin());
        let half = len / 2;
        let mut start = 0usize;
        while start < n {
            let (mut cr, mut ci) = (1.0f32, 0.0f32);
            for k in 0..half {
                let a = start + k;
                let b = a + half;
                let tr = re[b] * cr - im[b] * ci;
                let ti = re[b] * ci + im[b] * cr;
                re[b] = re[a] - tr;
                im[b] = im[a] - ti;
                re[a] += tr;
                im[a] += ti;
                let ncr = cr * wr - ci * wi;
                ci = cr * wi + ci * wr;
                cr = ncr;
            }
            start += len;
        }
        len <<= 1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: u32 = 8_000;

    /// A mono mix of pure tones at the given amplitudes, like a sustained chord with its root
    /// reinforced in the bass, the way real voicings sit.
    fn chord(freqs: &[(f64, f32)], seconds: f64) -> Vec<f32> {
        let n = (seconds * RATE as f64) as usize;
        (0..n)
            .map(|i| {
                let t = i as f64 / RATE as f64;
                freqs.iter().map(|(f, amp)| (2.0 * std::f64::consts::PI * f * t).sin() as f32 * amp).sum()
            })
            .collect()
    }

    fn key_of(samples: &[f32]) -> Option<Key> {
        let mut builder = ChromaBuilder::new(RATE);
        for &s in samples {
            builder.push(s);
        }
        builder.finish()
    }

    #[test]
    fn fft_of_sine_peaks_at_its_bin() {
        let bin = 100usize;
        let mut re = vec![0.0f32; FRAME];
        let mut im = vec![0.0f32; FRAME];
        for i in 0..FRAME {
            re[i] = (2.0 * std::f32::consts::PI * bin as f32 * i as f32 / FRAME as f32).sin();
        }
        fft(&mut re, &mut im);
        let mags: Vec<f32> = (0..FRAME / 2).map(|k| (re[k] * re[k] + im[k] * im[k]).sqrt()).collect();
        let (best, _) = mags.iter().enumerate().max_by(|a, b| a.1.total_cmp(b.1)).unwrap();
        assert_eq!(best, bin);
    }

    #[test]
    fn camelot_table_matches_the_wheel() {
        // Pitch class 0 = C. Majors run by fifths from 8B = C; minors share the number of their
        // relative major (three semitones up).
        let major = ["8B", "3B", "10B", "5B", "12B", "7B", "2B", "9B", "4B", "11B", "6B", "1B"];
        let minor = ["5A", "12A", "7A", "2A", "9A", "4A", "11A", "6A", "1A", "8A", "3A", "10A"];
        for pc in 0..12u8 {
            assert_eq!(Key { pc, major: true, confidence: 1.0 }.camelot(), major[pc as usize], "major pc {pc}");
            assert_eq!(Key { pc, major: false, confidence: 1.0 }.camelot(), minor[pc as usize], "minor pc {pc}");
        }
        // The anchors DJ software quotes.
        assert_eq!(Key { pc: 0, major: true, confidence: 1.0 }.camelot(), "8B");
        assert_eq!(Key { pc: 9, major: false, confidence: 1.0 }.camelot(), "8A");
    }

    #[test]
    fn detects_c_major_chord() {
        // C major voicing with the root in the bass: C3 C4 E4 G4 C5.
        let samples = chord(&[(130.81, 0.5), (261.63, 0.35), (329.63, 0.3), (392.00, 0.3), (523.25, 0.2)], 3.0);
        let key = key_of(&samples).expect("a clear chord has a key");
        assert!(key.major, "C major voicing is major, got {}", key.camelot());
        assert_eq!(key.pc, 0);
        assert_eq!(key.camelot(), "8B");
        assert!(key.confidence > 0.5, "confidence {}", key.confidence);
    }

    #[test]
    fn detects_a_minor_chord() {
        // A minor voicing with the root in the bass: A2 A3 C4 E4 A4.
        let samples = chord(&[(110.00, 0.5), (220.00, 0.35), (261.63, 0.3), (329.63, 0.3), (440.00, 0.2)], 3.0);
        let key = key_of(&samples).expect("a clear chord has a key");
        assert!(!key.major, "A minor voicing is minor, got {}", key.camelot());
        assert_eq!(key.pc, 9);
        assert_eq!(key.camelot(), "8A");
    }

    #[test]
    fn detects_g_major_chord() {
        // G major voicing: G2 G3 B3 D4 G4.
        let samples = chord(&[(98.00, 0.5), (196.00, 0.35), (246.94, 0.3), (293.66, 0.3), (392.00, 0.2)], 3.0);
        let key = key_of(&samples).unwrap();
        assert_eq!(key.camelot(), "9B");
    }

    #[test]
    fn too_short_audio_has_no_key() {
        let samples = chord(&[(261.63, 0.3), (329.63, 0.3), (392.00, 0.3)], 0.05);
        assert!(key_of(&samples).is_none());
    }

    #[test]
    fn silence_has_no_key() {
        let samples = vec![0.0f32; RATE as usize * 3];
        assert!(key_of(&samples).is_none());
    }

    #[test]
    fn noise_picks_something_but_stays_bounded() {
        let mut rng = 0x12345678u64;
        let samples: Vec<f32> = (0..RATE as usize * 3)
            .map(|_| {
                rng ^= rng << 13;
                rng ^= rng >> 7;
                rng ^= rng << 17;
                ((rng >> 11) as f64 / (1u64 << 53) as f64) as f32 * 2.0 - 1.0
            })
            .collect();
        let key = key_of(&samples).expect("noise still picks a profile");
        assert!((0.0..=1.0).contains(&key.confidence));
    }
}
