/** Golden-ratio constant (2^32 / φ), used to decorrelate successive words. */
const GOLDEN = 0x9e3779b9;

/** 2^32, the scale that maps a 32-bit unsigned integer onto `[0, 1)`. */
const TWO_POW_32 = 4294967296;

/**
 * `lowbias32` integer finaliser by Chris Wellons. It is a bijection on
 * 32-bit words and avalanches well, so it is safe to use as a mixer.
 */
function mix32(h: number): number {
  let x = h >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b);
  x ^= x >>> 16;
  return x >>> 0;
}

/** Folds one integer into a running 32-bit hash state. */
function absorb(h: number, v: number): number {
  return mix32(h ^ (Math.imul(v >>> 0, 0x85ebca6b) + GOLDEN));
}

/**
 * Deterministic 32-bit hash of four integers. Each argument is truncated to
 * its unsigned 32-bit value. The same inputs always give the same output.
 */
export function hash32(a: number, b: number, c: number, d: number): number {
  return absorb(absorb(absorb(absorb(0, a), b), c), d);
}

/**
 * Counter-based xorshift128 generator. Each instance is an independent
 * stream; create one per pixel sample with {@link Rng.forPixel} so that the
 * output depends only on `(seed, x, y, pass)` and never on scheduling.
 */
export class Rng {
  private s0: number;
  private s1: number;
  private s2: number;
  private s3: number;

  private constructor(s0: number, s1: number, s2: number, s3: number) {
    // xorshift state must not be all zero: that state is a fixed point.
    if ((s0 | s1 | s2 | s3) === 0) {
      s0 = GOLDEN;
    }
    this.s0 = s0;
    this.s1 = s1;
    this.s2 = s2;
    this.s3 = s3;
  }

  /**
   * Stream for one pixel, pass and seed. Inputs are truncated to unsigned
   * 32-bit integers. The stream depends only on the four arguments (R1).
   */
  static forPixel(seed: number, x: number, y: number, pass: number): Rng {
    const w0 = hash32(seed, x, y, pass);
    const w1 = mix32(w0 + GOLDEN);
    const w2 = mix32(w1 + GOLDEN);
    const w3 = mix32(w2 + GOLDEN);
    return new Rng(w0 | 0, w1 | 0, w2 | 0, w3 | 0);
  }

  /** Next pseudo-random number, uniformly distributed in `[0, 1)`. */
  next(): number {
    let t = this.s0 ^ (this.s0 << 11);
    this.s0 = this.s1;
    this.s1 = this.s2;
    this.s2 = this.s3;
    t ^= t >>> 8;
    this.s3 = (this.s3 ^ (this.s3 >>> 19) ^ t) | 0;
    return (this.s3 >>> 0) / TWO_POW_32;
  }
}
