import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  Accumulator,
  Camera,
  Plane,
  Sphere,
  Vec3,
  buildScene,
  emissive,
  glass,
  lambertian,
  renderTile,
  tilesFor,
  type Scene,
  type Settings,
  type Tile,
} from "../src/index.js";

/** Small scene with a floor, a diffuse sphere, an emitter and a glass sphere. */
function testScene(): Scene {
  return buildScene({
    primitives: [
      new Sphere(new Vec3(0, 0, 0), 0.5, 0),
      new Sphere(new Vec3(1.5, 0.5, 0), 0.4, 1),
      new Sphere(new Vec3(-1, 0, 0.5), 0.5, 2),
    ],
    planes: [new Plane(new Vec3(0, -1, 0), new Vec3(0, 1, 0), 0)],
    materials: [lambertian(new Vec3(0.7, 0.6, 0.5)), emissive(new Vec3(4, 4, 4)), glass(1.5)],
    background: new Vec3(0.1, 0.1, 0.1),
    camera: new Camera({
      from: new Vec3(0, 1, 5),
      at: new Vec3(0, 0, 0),
      up: new Vec3(0, 1, 0),
      vfovDeg: 40,
      aspect: 1.5,
      aperture: 0,
    }),
  });
}

const SCENE = testScene();

/** Tiny settings shared by the tests: 24×16 image, two passes of two samples. */
const SETTINGS: Settings = {
  width: 24,
  height: 16,
  samplesPerPass: 2,
  passes: 2,
  maxDepth: 4,
  seed: 7,
};

/** Bytes of a Float32Array, for bit-exact comparison. */
function bits(a: Float32Array): Uint8Array {
  return new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
}

/** Renders every pass into an accumulator, adding tiles in the order given. */
function renderAll(tiles: readonly Tile[]): Accumulator {
  const acc = new Accumulator(SETTINGS.width, SETTINGS.height, SETTINGS.samplesPerPass);
  for (let pass = 0; pass < SETTINGS.passes; pass++) {
    for (const tile of tiles) {
      acc.add(tile, renderTile(SCENE, SETTINGS, tile, pass));
    }
  }
  return acc;
}

describe("tilesFor", () => {
  it("covers every pixel exactly once for any size, including sizes that do not divide the image", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 70 }),
        fc.integer({ min: 1, max: 70 }),
        fc.integer({ min: 1, max: 70 }),
        (width, height, size) => {
          const hits = new Uint8Array(width * height);
          for (const tile of tilesFor(width, height, size)) {
            expect(tile.w).toBeGreaterThanOrEqual(1);
            expect(tile.h).toBeGreaterThanOrEqual(1);
            expect(tile.w).toBeLessThanOrEqual(size);
            expect(tile.h).toBeLessThanOrEqual(size);
            expect(tile.x0 + tile.w).toBeLessThanOrEqual(width);
            expect(tile.y0 + tile.h).toBeLessThanOrEqual(height);
            for (let y = tile.y0; y < tile.y0 + tile.h; y++) {
              for (let x = tile.x0; x < tile.x0 + tile.w; x++) {
                hits[y * width + x]! += 1;
              }
            }
          }
          expect(hits.every((count) => count === 1)).toBe(true);
        },
      ),
      { numRuns: 200 },
    );
  });

  it("returns a single tile when the size covers the whole image", () => {
    expect(tilesFor(24, 16, 64)).toEqual([{ x0: 0, y0: 0, w: 24, h: 16 }]);
  });

  it("lists tiles row by row and clips the last column and row", () => {
    expect(tilesFor(5, 3, 2)).toEqual([
      { x0: 0, y0: 0, w: 2, h: 2 },
      { x0: 2, y0: 0, w: 2, h: 2 },
      { x0: 4, y0: 0, w: 1, h: 2 },
      { x0: 0, y0: 2, w: 2, h: 1 },
      { x0: 2, y0: 2, w: 2, h: 1 },
      { x0: 4, y0: 2, w: 1, h: 1 },
    ]);
  });

  it("rejects arguments outside [1, 4096] or not integers", () => {
    const invalid: [number, number, number][] = [
      [0, 1, 1],
      [1, 0, 1],
      [1, 1, 0],
      [4097, 1, 1],
      [1, 4097, 1],
      [1, 1, 4097],
      [1.5, 1, 1],
      [1, 1, Number.NaN],
      [Number.POSITIVE_INFINITY, 1, 1],
    ];
    for (const [width, height, size] of invalid) {
      expect(() => tilesFor(width, height, size)).toThrow(RangeError);
    }
  });
});

describe("renderTile", () => {
  it("returns w·h·3 finite, non-negative sums", () => {
    const tile: Tile = { x0: 3, y0: 2, w: 5, h: 4 };
    const out = renderTile(SCENE, SETTINGS, tile, 0);
    expect(out).toBeInstanceOf(Float32Array);
    expect(out.length).toBe(5 * 4 * 3);
    for (const v of out) {
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(0);
    }
  });

  it("is a pure function of its inputs", () => {
    const tile: Tile = { x0: 0, y0: 0, w: 8, h: 8 };
    expect(bits(renderTile(SCENE, SETTINGS, tile, 1))).toEqual(
      bits(renderTile(SCENE, SETTINGS, tile, 1)),
    );
  });

  it("gives different sums for different passes", () => {
    const tile: Tile = { x0: 0, y0: 0, w: 8, h: 8 };
    expect(bits(renderTile(SCENE, SETTINGS, tile, 0))).not.toEqual(
      bits(renderTile(SCENE, SETTINGS, tile, 1)),
    );
  });

  it("gives the same sums for a pixel whatever tile contains it", () => {
    const whole = renderTile(SCENE, SETTINGS, { x0: 0, y0: 0, w: 24, h: 16 }, 0);
    const part: Tile = { x0: 7, y0: 5, w: 3, h: 2 };
    const sub = renderTile(SCENE, SETTINGS, part, 0);
    for (let dy = 0; dy < part.h; dy++) {
      for (let dx = 0; dx < part.w; dx++) {
        const from = ((part.y0 + dy) * 24 + part.x0 + dx) * 3;
        const to = (dy * part.w + dx) * 3;
        expect(Array.from(sub.subarray(to, to + 3))).toEqual(
          Array.from(whole.subarray(from, from + 3)),
        );
      }
    }
  });

  it("rejects tiles that are empty or extend past the image", () => {
    const bad: Tile[] = [
      { x0: 0, y0: 0, w: 0, h: 1 },
      { x0: 0, y0: 0, w: 1, h: 0 },
      { x0: -1, y0: 0, w: 1, h: 1 },
      { x0: 0, y0: 16, w: 1, h: 1 },
      { x0: 20, y0: 0, w: 5, h: 1 },
      { x0: 0, y0: 15, w: 1, h: 2 },
    ];
    for (const tile of bad) {
      expect(() => renderTile(SCENE, SETTINGS, tile, 0)).toThrow(RangeError);
    }
  });

  it("rejects a pass outside [0, passes)", () => {
    const tile: Tile = { x0: 0, y0: 0, w: 1, h: 1 };
    for (const pass of [-1, SETTINGS.passes, 0.5, Number.NaN]) {
      expect(() => renderTile(SCENE, SETTINGS, tile, pass)).toThrow(RangeError);
    }
  });

  it("rejects settings with a field outside its range", () => {
    const tile: Tile = { x0: 0, y0: 0, w: 1, h: 1 };
    const broken: Partial<Settings>[] = [
      { width: 0 },
      { height: 4097 },
      { samplesPerPass: 0 },
      { samplesPerPass: 4097 },
      { passes: 0 },
      { maxDepth: 0 },
      { maxDepth: 257 },
      { seed: -1 },
      { seed: 0x1_0000_0000 },
      { seed: 1.5 },
    ];
    for (const override of broken) {
      expect(() => renderTile(SCENE, { ...SETTINGS, ...override }, tile, 0)).toThrow(RangeError);
    }
  });
});

describe("determinism (D1)", () => {
  it("renders the same 24×16 image bit-for-bit for tile sizes 8 and 5 in any tile order", () => {
    const reference = renderAll(tilesFor(SETTINGS.width, SETTINGS.height, 24)).mean();
    const orders = fc.constantFrom(5, 8).chain((size) => {
      const tiles = tilesFor(SETTINGS.width, SETTINGS.height, size);
      return fc.shuffledSubarray(tiles, { minLength: tiles.length, maxLength: tiles.length });
    });
    fc.assert(
      fc.property(orders, (order) => {
        expect(bits(renderAll(order).mean())).toEqual(bits(reference));
      }),
      { numRuns: 30 },
    );
  });
});
