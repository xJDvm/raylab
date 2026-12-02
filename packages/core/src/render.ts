import { MAX_DEPTH, radiance, type IntegratorStats } from "./integrator.js";
import { Rng } from "./rng.js";
import type { Scene } from "./scene.js";
import { assertInteger } from "./validate.js";

/** Largest accepted image width, height and tile size, in pixels. */
export const MAX_IMAGE_SIZE = 4096;

/** Largest accepted number of samples per pixel in one pass. */
export const MAX_SAMPLES_PER_PASS = 4096;

/** Largest accepted number of passes. */
export const MAX_PASSES = 4096;

/** Largest accepted seed: a 32-bit unsigned integer. */
export const MAX_SEED = 0xffffffff;

/** Parameters that determine the image produced by a render. */
export interface Settings {
  /** Image width in pixels, an integer in `[1, 4096]`. */
  readonly width: number;
  /** Image height in pixels, an integer in `[1, 4096]`. */
  readonly height: number;
  /** Samples per pixel in each pass, an integer in `[1, 4096]`. */
  readonly samplesPerPass: number;
  /** Number of passes, an integer in `[1, 4096]`. */
  readonly passes: number;
  /** Maximum number of surface vertices on a path, an integer in `[1, 256]`. */
  readonly maxDepth: number;
  /** Seed of the random streams, an integer in `[0, 2³²)`. */
  readonly seed: number;
}

/** Axis-aligned rectangle of pixels: columns `x0 … x0+w-1`, rows `y0 … y0+h-1`. */
export interface Tile {
  /** Left column. */
  readonly x0: number;
  /** Top row. */
  readonly y0: number;
  /** Width in pixels, at least 1. */
  readonly w: number;
  /** Height in pixels, at least 1. */
  readonly h: number;
}

/**
 * Splits a `width × height` image into tiles of at most `size × size` pixels.
 * Tiles are returned in row-major order, cover every pixel exactly once, and
 * are clipped at the right and bottom edges when the size does not divide
 * the image.
 *
 * @throws {RangeError} if any argument is not an integer in `[1, 4096]`.
 */
export function tilesFor(width: number, height: number, size: number): Tile[] {
  assertInteger(width, "width", 1, MAX_IMAGE_SIZE);
  assertInteger(height, "height", 1, MAX_IMAGE_SIZE);
  assertInteger(size, "tile size", 1, MAX_IMAGE_SIZE);

  const tiles: Tile[] = [];
  for (let y0 = 0; y0 < height; y0 += size) {
    for (let x0 = 0; x0 < width; x0 += size) {
      tiles.push({
        x0,
        y0,
        w: Math.min(size, width - x0),
        h: Math.min(size, height - y0),
      });
    }
  }
  return tiles;
}

/**
 * Renders one tile of one pass and returns the linear RGB sums of its pixels.
 *
 * The result holds `tile.w · tile.h · 3` values in row-major order, one
 * `(r, g, b)` triple per pixel. Each value is the sum over `samplesPerPass`
 * path-traced samples, so dividing by the sample count gives the mean.
 *
 * Sample `s` of pass `p` draws from `Rng.forPixel(seed, x, y, p·spp + s)`.
 * Every sample therefore has its own stream that depends only on the seed,
 * the pixel, the pass and the sample index, never on the tile that contains
 * the pixel. This makes the image independent of tile size and tile order.
 *
 * @throws {RangeError} if `settings`, `pass` or `tile` is out of range or
 *   the tile is not inside the image.
 */
export function renderTile(
  scene: Scene,
  settings: Settings,
  tile: Tile,
  pass: number,
): Float32Array {
  validateSettings(settings);
  assertTileInside(tile, settings.width, settings.height);
  assertInteger(pass, "pass", 0, settings.passes - 1);

  const { width, height, samplesPerPass, maxDepth, seed } = settings;
  const options = { maxDepth };
  const stats: IntegratorStats = { invalidSamples: 0 };
  const out = new Float32Array(tile.w * tile.h * 3);

  let o = 0;
  for (let dy = 0; dy < tile.h; dy++) {
    const y = tile.y0 + dy;
    for (let dx = 0; dx < tile.w; dx++) {
      const x = tile.x0 + dx;
      let r = 0;
      let g = 0;
      let b = 0;
      for (let s = 0; s < samplesPerPass; s++) {
        const rng = Rng.forPixel(seed, x, y, pass * samplesPerPass + s);
        // Jitter the sample uniformly inside its pixel; image rows grow downwards.
        const u = (x + rng.next()) / width;
        const v = 1 - (y + rng.next()) / height;
        const c = radiance(scene, scene.camera.ray(u, v, rng), rng, options, stats);
        r += c.x;
        g += c.y;
        b += c.z;
      }
      out[o++] = r;
      out[o++] = g;
      out[o++] = b;
    }
  }
  return out;
}

/**
 * Checks every field of `settings`.
 *
 * @throws {RangeError} if a field is outside its range.
 */
function validateSettings(settings: Settings): void {
  assertInteger(settings.width, "width", 1, MAX_IMAGE_SIZE);
  assertInteger(settings.height, "height", 1, MAX_IMAGE_SIZE);
  assertInteger(settings.samplesPerPass, "samplesPerPass", 1, MAX_SAMPLES_PER_PASS);
  assertInteger(settings.passes, "passes", 1, MAX_PASSES);
  assertInteger(settings.maxDepth, "maxDepth", 1, MAX_DEPTH);
  assertInteger(settings.seed, "seed", 0, MAX_SEED);
}

/**
 * Checks that `tile` is non-empty and lies inside a `width × height` image.
 *
 * @throws {RangeError} if the tile is empty or extends past the image.
 */
export function assertTileInside(tile: Tile, width: number, height: number): void {
  assertInteger(tile.x0, "tile x0", 0, width - 1);
  assertInteger(tile.y0, "tile y0", 0, height - 1);
  assertInteger(tile.w, "tile width", 1, width - tile.x0);
  assertInteger(tile.h, "tile height", 1, height - tile.y0);
}
