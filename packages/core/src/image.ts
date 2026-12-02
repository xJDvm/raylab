import {
  MAX_IMAGE_SIZE,
  MAX_SAMPLES_PER_PASS,
  assertTileInside,
  type Tile,
} from "./render.js";
import { assertInteger } from "./validate.js";

/** Rec. 709 luminance weights for linear RGB. */
const LUMA = [0.2126, 0.7152, 0.0722] as const;

/**
 * Largest tone-mapping input. Anything brighter maps to white, and capping the
 * input keeps the tone curve finite for large sums.
 */
const MAX_TONE_INPUT = 1e6;

/** Threshold of the linear segment of the sRGB transfer function. */
const SRGB_LINEAR_THRESHOLD = 0.0031308;

/**
 * Sums per-pixel linear RGB radiance over tiles and passes, and turns the
 * running mean into 8-bit RGBA for display.
 *
 * Every pixel keeps its own sample count, so a partially rendered image still
 * averages correctly. Each call to {@link Accumulator.add} adds
 * `samplesPerPass` samples to every pixel of its tile.
 */
export class Accumulator {
  /** Image width in pixels. */
  readonly width: number;
  /** Image height in pixels. */
  readonly height: number;
  /** Samples that one tile of one pass adds to each of its pixels. */
  readonly samplesPerPass: number;
  private readonly sums: Float32Array;
  private readonly counts: Uint32Array;

  /**
   * @throws {RangeError} if `width` or `height` is not an integer in
   *   `[1, 4096]`, or `samplesPerPass` is not an integer in `[1, 4096]`.
   */
  constructor(width: number, height: number, samplesPerPass: number) {
    assertInteger(width, "width", 1, MAX_IMAGE_SIZE);
    assertInteger(height, "height", 1, MAX_IMAGE_SIZE);
    assertInteger(samplesPerPass, "samplesPerPass", 1, MAX_SAMPLES_PER_PASS);
    this.width = width;
    this.height = height;
    this.samplesPerPass = samplesPerPass;
    this.sums = new Float32Array(width * height * 3);
    this.counts = new Uint32Array(width * height);
  }

  /**
   * Adds the sums of one tile of one pass. `data` holds `tile.w · tile.h · 3`
   * finite values in row-major order, as returned by `renderTile`.
   *
   * @throws {RangeError} if the tile is outside the image, `data` has the
   *   wrong length, or `data` contains a non-finite value.
   */
  add(tile: Tile, data: Float32Array): void {
    assertTileInside(tile, this.width, this.height);
    if (data.length !== tile.w * tile.h * 3) {
      throw new RangeError("tile data must hold w·h·3 values");
    }
    for (const value of data) {
      if (!Number.isFinite(value)) {
        throw new RangeError("tile data must be finite");
      }
    }

    let i = 0;
    for (let dy = 0; dy < tile.h; dy++) {
      for (let dx = 0; dx < tile.w; dx++) {
        const p = (tile.y0 + dy) * this.width + tile.x0 + dx;
        this.counts[p] = this.counts[p]! + this.samplesPerPass;
        this.sums[3 * p] = this.sums[3 * p]! + data[i]!;
        this.sums[3 * p + 1] = this.sums[3 * p + 1]! + data[i + 1]!;
        this.sums[3 * p + 2] = this.sums[3 * p + 2]! + data[i + 2]!;
        i += 3;
      }
    }
  }

  /**
   * Mean linear RGB per pixel, in row-major order with three values per pixel.
   * A pixel that has received no samples is black.
   */
  mean(): Float32Array {
    const out = new Float32Array(this.sums.length);
    for (let p = 0; p < this.counts.length; p++) {
      const n = this.counts[p]!;
      if (n === 0) {
        continue;
      }
      out[3 * p] = this.sums[3 * p]! / n;
      out[3 * p + 1] = this.sums[3 * p + 1]! / n;
      out[3 * p + 2] = this.sums[3 * p + 2]! / n;
    }
    return out;
  }

  /**
   * Tone-maps the mean image to 8-bit RGBA, row-major, four bytes per pixel.
   * Each linear channel is multiplied by `exposure`, passed through the ACES
   * filmic fit of Narkowicz, then encoded with the sRGB transfer function.
   * Alpha is always 255, and a black pixel maps to `(0, 0, 0, 255)`.
   *
   * @throws {RangeError} if `exposure` is not a non-negative finite number.
   */
  toRgba8(exposure: number): Uint8Array {
    if (!(exposure >= 0) || !Number.isFinite(exposure)) {
      throw new RangeError("exposure must be a non-negative finite number");
    }
    const mean = this.mean();
    const out = new Uint8Array(this.counts.length * 4);
    for (let p = 0; p < this.counts.length; p++) {
      out[4 * p] = encodeChannel(mean[3 * p]! * exposure);
      out[4 * p + 1] = encodeChannel(mean[3 * p + 1]! * exposure);
      out[4 * p + 2] = encodeChannel(mean[3 * p + 2]! * exposure);
      out[4 * p + 3] = 255;
    }
    return out;
  }
}

/**
 * Root-mean-square difference of luminance between two mean images, per pixel.
 * Used as a cheap convergence proxy: it falls as more passes are averaged.
 * Both arrays hold linear RGB triples in row-major order, as returned by
 * {@link Accumulator.mean}.
 *
 * @throws {RangeError} if the arrays differ in length, are empty, or their
 *   length is not a multiple of three.
 */
export function noiseEstimate(prevMean: Float32Array, currMean: Float32Array): number {
  if (
    prevMean.length !== currMean.length ||
    prevMean.length === 0 ||
    prevMean.length % 3 !== 0
  ) {
    throw new RangeError("means must be equal-length, non-empty RGB arrays");
  }
  const pixels = prevMean.length / 3;
  let sumSquares = 0;
  for (let i = 0; i < prevMean.length; i += 3) {
    const diff = luminance(currMean, i) - luminance(prevMean, i);
    sumSquares += diff * diff;
  }
  return Math.sqrt(sumSquares / pixels);
}

/** Luminance of the RGB triple starting at index `i`. */
function luminance(rgb: Float32Array, i: number): number {
  return LUMA[0] * rgb[i]! + LUMA[1] * rgb[i + 1]! + LUMA[2] * rgb[i + 2]!;
}

/**
 * Tone-maps one linear channel value to an 8-bit code: ACES fit, then sRGB.
 * Negative and NaN inputs map to 0; very large inputs map to 255.
 */
function encodeChannel(linear: number): number {
  const x = linear > 0 ? Math.min(linear, MAX_TONE_INPUT) : 0;
  const toned = clamp01((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14));
  const encoded =
    toned <= SRGB_LINEAR_THRESHOLD
      ? 12.92 * toned
      : 1.055 * toned ** (1 / 2.4) - 0.055;
  return Math.round(255 * clamp01(encoded));
}

/** Clamps `v` to `[0, 1]`. */
function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}
