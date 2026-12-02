import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { Rng, hash32 } from "../src/index.js";

const uint32 = fc.integer({ min: 0, max: 0xffffffff });
const pixelCoord = fc.integer({ min: 0, max: 4095 });
const passIndex = fc.integer({ min: 0, max: 0x7fffffff });

function draw(rng: Rng, n: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    out.push(rng.next());
  }
  return out;
}

describe("hash32", () => {
  it("is deterministic", () => {
    expect(hash32(1, 2, 3, 4)).toBe(hash32(1, 2, 3, 4));
  });

  it("changes when any single argument changes", () => {
    const base = hash32(7, 11, 13, 17);
    expect(hash32(8, 11, 13, 17)).not.toBe(base);
    expect(hash32(7, 12, 13, 17)).not.toBe(base);
    expect(hash32(7, 11, 14, 17)).not.toBe(base);
    expect(hash32(7, 11, 13, 18)).not.toBe(base);
  });

  it("returns an unsigned 32-bit integer", () => {
    fc.assert(
      fc.property(uint32, uint32, uint32, uint32, (a, b, c, d) => {
        const h = hash32(a, b, c, d);
        expect(Number.isInteger(h)).toBe(true);
        expect(h).toBeGreaterThanOrEqual(0);
        expect(h).toBeLessThanOrEqual(0xffffffff);
      }),
      { numRuns: 200 },
    );
  });
});

describe("Rng", () => {
  it("next() always lies in [0, 1)", () => {
    fc.assert(
      fc.property(uint32, pixelCoord, pixelCoord, passIndex, (seed, x, y, pass) => {
        const rng = Rng.forPixel(seed, x, y, pass);
        for (let i = 0; i < 64; i++) {
          const v = rng.next();
          expect(v).toBeGreaterThanOrEqual(0);
          expect(v).toBeLessThan(1);
        }
      }),
      { numRuns: 200 },
    );
  });

  it("the same (seed, x, y, pass) yields the same sequence (R1)", () => {
    fc.assert(
      fc.property(uint32, pixelCoord, pixelCoord, passIndex, (seed, x, y, pass) => {
        expect(draw(Rng.forPixel(seed, x, y, pass), 32)).toEqual(
          draw(Rng.forPixel(seed, x, y, pass), 32),
        );
      }),
      { numRuns: 200 },
    );
  });

  it("a different pass yields a different sequence (R1)", () => {
    fc.assert(
      fc.property(uint32, pixelCoord, pixelCoord, passIndex, (seed, x, y, pass) => {
        const a = draw(Rng.forPixel(seed, x, y, pass), 8);
        const b = draw(Rng.forPixel(seed, x, y, pass + 1), 8);
        expect(a).not.toEqual(b);
      }),
      { numRuns: 200 },
    );
  });

  it("a different pixel yields a different sequence", () => {
    fc.assert(
      fc.property(uint32, pixelCoord, pixelCoord, passIndex, (seed, x, y, pass) => {
        const a = draw(Rng.forPixel(seed, x, y, pass), 8);
        const b = draw(Rng.forPixel(seed, x + 1, y, pass), 8);
        expect(a).not.toEqual(b);
      }),
      { numRuns: 200 },
    );
  });

  it("seed 0 does not degenerate", () => {
    const samples: number[] = [];
    for (let x = 0; x < 8; x++) {
      for (let y = 0; y < 8; y++) {
        samples.push(...draw(Rng.forPixel(0, x, y, 0), 128));
      }
    }
    const distinct = new Set(samples);
    expect(distinct.size).toBeGreaterThan(samples.length * 0.99);
    expect(samples.some((v) => v !== 0)).toBe(true);
    const mean = samples.reduce((s, v) => s + v, 0) / samples.length;
    expect(mean).toBeGreaterThan(0.45);
    expect(mean).toBeLessThan(0.55);
  });

  it("a zero-seeded stream and a non-zero-seeded stream differ", () => {
    expect(draw(Rng.forPixel(0, 3, 5, 1), 8)).not.toEqual(draw(Rng.forPixel(1, 3, 5, 1), 8));
  });
});
