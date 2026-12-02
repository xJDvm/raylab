import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { Accumulator, noiseEstimate, type Tile } from "../src/index.js";

const ONE_PIXEL: Tile = { x0: 0, y0: 0, w: 1, h: 1 };

/** 8-bit code of the red channel of a 1×1 image whose linear value is `value`. */
function redCode(value: number): number {
  const acc = new Accumulator(1, 1, 1);
  acc.add(ONE_PIXEL, Float32Array.of(value, value, value));
  return acc.toRgba8(1)[0]!;
}

describe("Accumulator", () => {
  it("rejects dimensions and sample counts outside [1, 4096]", () => {
    const invalid: [number, number, number][] = [
      [0, 1, 1],
      [1, 0, 1],
      [1, 1, 0],
      [4097, 1, 1],
      [1, 4097, 1],
      [1, 1, 4097],
      [1.5, 1, 1],
      [1, 1, Number.NaN],
    ];
    for (const [w, h, spp] of invalid) {
      expect(() => new Accumulator(w, h, spp)).toThrow(RangeError);
    }
  });

  it("is black before any sample is added", () => {
    expect(Array.from(new Accumulator(2, 2, 3).mean())).toEqual(new Array(12).fill(0));
  });

  it("divides the summed radiance by the samples per pixel", () => {
    const acc = new Accumulator(1, 1, 4);
    acc.add(ONE_PIXEL, Float32Array.of(8, 4, 2));
    expect(Array.from(acc.mean())).toEqual([2, 1, 0.5]);
  });

  it("averages over passes that add the same number of samples", () => {
    fc.assert(
      fc.property(
        fc.array(fc.float({ min: 0, max: 100, noNaN: true }), { minLength: 1, maxLength: 8 }),
        fc.integer({ min: 1, max: 16 }),
        (values, spp) => {
          const acc = new Accumulator(1, 1, spp);
          for (const v of values) {
            acc.add(ONE_PIXEL, Float32Array.of(v * spp, v * spp, v * spp));
          }
          const expected = values.reduce((a, b) => a + b, 0) / values.length;
          expect(acc.mean()[0]).toBeCloseTo(expected, 3);
        },
      ),
      { numRuns: 200 },
    );
  });

  it("adds a partial tile only to the pixels it covers", () => {
    const acc = new Accumulator(3, 2, 2);
    acc.add({ x0: 1, y0: 1, w: 1, h: 1 }, Float32Array.of(4, 8, 12));
    const mean = acc.mean();
    // Pixel (1, 1) is index 4 in a 3-wide image, so its RGB starts at 12.
    expect(Array.from(mean.subarray(12, 15))).toEqual([2, 4, 6]);
    expect(Array.from(mean.subarray(0, 12)).every((v) => v === 0)).toBe(true);
    expect(Array.from(mean.subarray(15)).every((v) => v === 0)).toBe(true);
  });

  it("keeps a per-pixel sample count when pixels receive different numbers of passes", () => {
    const acc = new Accumulator(2, 1, 1);
    acc.add({ x0: 0, y0: 0, w: 1, h: 1 }, Float32Array.of(3, 3, 3));
    acc.add({ x0: 0, y0: 0, w: 2, h: 1 }, Float32Array.of(1, 1, 1, 5, 5, 5));
    expect(Array.from(acc.mean())).toEqual([2, 2, 2, 5, 5, 5]);
  });

  it("rejects tiles outside the image, wrong lengths and non-finite data", () => {
    const acc = new Accumulator(2, 2, 1);
    expect(() => acc.add({ x0: 1, y0: 0, w: 2, h: 1 }, new Float32Array(6))).toThrow(RangeError);
    expect(() => acc.add(ONE_PIXEL, new Float32Array(2))).toThrow(RangeError);
    expect(() => acc.add(ONE_PIXEL, Float32Array.of(1, Number.NaN, 0))).toThrow(RangeError);
    expect(() => acc.add(ONE_PIXEL, Float32Array.of(0, Number.POSITIVE_INFINITY, 0))).toThrow(
      RangeError,
    );
  });
});

describe("Accumulator.toRgba8", () => {
  it("maps a black image to 0 with alpha 255", () => {
    const acc = new Accumulator(3, 2, 1);
    const rgba = acc.toRgba8(1);
    expect(rgba.length).toBe(3 * 2 * 4);
    for (let i = 0; i < rgba.length; i += 4) {
      expect(Array.from(rgba.subarray(i, i + 4))).toEqual([0, 0, 0, 255]);
    }
  });

  it("maps zero radiance to 0 at any exposure", () => {
    const acc = new Accumulator(1, 1, 1);
    acc.add(ONE_PIXEL, Float32Array.of(0, 0, 0));
    expect(Array.from(acc.toRgba8(1000))).toEqual([0, 0, 0, 255]);
  });

  it("maps a unit radiance through the ACES fit and sRGB encoding", () => {
    // ACES(1) = 2.54 / 3.16 ≈ 0.8038, and sRGB of that is ≈ 0.9083, i.e. 231.6 → 232.
    expect(redCode(1)).toBe(232);
  });

  it("keeps the alpha channel at 255 for any radiance", () => {
    fc.assert(
      fc.property(fc.float({ min: 0, max: 1e6, noNaN: true }), (v) => {
        const acc = new Accumulator(1, 1, 1);
        acc.add(ONE_PIXEL, Float32Array.of(v, v, v));
        expect(acc.toRgba8(1)[3]).toBe(255);
      }),
      { numRuns: 200 },
    );
  });

  it("is monotone in radiance and stays within [0, 255]", () => {
    fc.assert(
      fc.property(
        fc.float({ min: 0, max: 50, noNaN: true }),
        fc.float({ min: 0, max: 50, noNaN: true }),
        (a, b) => {
          const lo = Math.min(a, b);
          const hi = Math.max(a, b);
          const codeLo = redCode(lo);
          const codeHi = redCode(hi);
          expect(codeLo).toBeLessThanOrEqual(codeHi);
          expect(codeHi).toBeGreaterThanOrEqual(0);
          expect(codeHi).toBeLessThanOrEqual(255);
        },
      ),
      { numRuns: 200 },
    );
  });

  it("maps very bright radiance to 255 without producing NaN", () => {
    expect(redCode(1e30)).toBe(255);
  });

  it("rejects an exposure that is negative, NaN or infinite", () => {
    const acc = new Accumulator(1, 1, 1);
    for (const exposure of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => acc.toRgba8(exposure)).toThrow(RangeError);
    }
  });
});

/** RGB array of `values`, truncated to a whole number of pixels. */
function rgbOf(values: readonly number[]): Float32Array {
  return Float32Array.from(values.slice(0, values.length - (values.length % 3)));
}

describe("noiseEstimate", () => {
  it("is zero for identical means", () => {
    fc.assert(
      fc.property(
        fc.array(fc.float({ min: 0, max: 10, noNaN: true }), { minLength: 3, maxLength: 60 }),
        (values) => {
          const rgb = rgbOf(values);
          expect(noiseEstimate(rgb, rgb)).toBe(0);
        },
      ),
      { numRuns: 200 },
    );
  });

  it("is symmetric and non-negative", () => {
    fc.assert(
      fc.property(
        fc.array(fc.float({ min: 0, max: 10, noNaN: true }), { minLength: 3, maxLength: 30 }),
        fc.array(fc.float({ min: 0, max: 10, noNaN: true }), { minLength: 3, maxLength: 30 }),
        (a, b) => {
          const n = Math.min(a.length, b.length);
          const x = rgbOf(a.slice(0, n));
          const y = rgbOf(b.slice(0, n));
          const forward = noiseEstimate(x, y);
          expect(forward).toBeGreaterThanOrEqual(0);
          expect(forward).toBe(noiseEstimate(y, x));
        },
      ),
      { numRuns: 200 },
    );
  });

  it("is the RMS of per-pixel luminance differences", () => {
    // One of two pixels differs by unit luminance: RMS = sqrt(1/2).
    const prev = new Float32Array(6);
    const curr = Float32Array.of(1, 1, 1, 0, 0, 0);
    expect(noiseEstimate(prev, curr)).toBeCloseTo(Math.SQRT1_2, 6);
  });

  it("weights green most, using the Rec. 709 luminance", () => {
    const black = new Float32Array(3);
    expect(noiseEstimate(black, Float32Array.of(0, 1, 0))).toBeCloseTo(0.7152, 6);
    expect(noiseEstimate(black, Float32Array.of(0, 0, 1))).toBeCloseTo(0.0722, 6);
  });

  it("rejects means of different lengths, empty means and lengths that are not RGB triples", () => {
    expect(() => noiseEstimate(new Float32Array(3), new Float32Array(6))).toThrow(RangeError);
    expect(() => noiseEstimate(new Float32Array(0), new Float32Array(0))).toThrow(RangeError);
    expect(() => noiseEstimate(new Float32Array(4), new Float32Array(4))).toThrow(RangeError);
  });
});
