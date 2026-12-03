/**
 * In-place iterative radix-2 Cooley-Tukey FFT.
 *
 * A direct port of `fft` in `src-tauri/src/keydetect.rs`, including its sign convention
 * (a negative angle, so the forward transform is the one that puts a sine at its own
 * bin). `re` and `im` must be the same length, and that length must be a power of two.
 */

export function fft(re: Float32Array, im: Float32Array): void {
  const n = re.length;

  // Bit-reversal permutation.
  let j = 0;
  for (let i = 0; i < n; i += 1) {
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
    let m = n >> 1;
    while (m > 0 && (j & m) !== 0) {
      j &= ~m;
      m >>= 1;
    }
    j |= m;
  }

  // Butterflies.
  let len = 2;
  while (len <= n) {
    const angle = (-2 * Math.PI) / len;
    const wr = Math.cos(angle);
    const wi = Math.sin(angle);
    const half = len >> 1;
    for (let start = 0; start < n; start += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < half; k += 1) {
        const a = start + k;
        const b = a + half;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
    len <<= 1;
  }
}
