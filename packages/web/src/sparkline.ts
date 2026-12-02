/**
 * Geometry of the noise sparkline: noise values mapped to points of an SVG
 * chart on a logarithmic scale. Pure, so it is unit-tested in Node.
 */

/** Smallest noise value drawn; smaller values are raised to it so the logarithm is finite. */
export const NOISE_FLOOR = 1e-6;

/** Vertical margin inside the chart, so that the line is not clipped, in user units. */
const PADDING = 2;

/** A point of the chart in SVG user units. */
export interface Point {
  readonly x: number;
  readonly y: number;
}

/**
 * Maps a series of noise values to chart points. Points are spaced evenly from
 * the left to the right edge; larger noise is drawn higher. The vertical scale
 * is logarithmic, so equal ratios between passes give equal vertical steps.
 *
 * - no values: no points;
 * - one value: a single point at the centre;
 * - a flat series (all values equal): every point on the centre line.
 *
 * @param values noise per pass, each finite and non-negative; zeros are drawn at {@link NOISE_FLOOR}.
 * @param width chart width, finite and positive.
 * @param height chart height, finite and greater than twice the vertical margin.
 * @returns the points in the order of `values`.
 * @throws {RangeError} if a value is not finite or is negative, or the size is invalid.
 */
export function sparklinePoints(
  values: readonly number[],
  width: number,
  height: number,
): Point[] {
  if (!Number.isFinite(width) || width <= 0) {
    throw new RangeError("chart width must be a finite positive number");
  }
  if (!Number.isFinite(height) || height <= 2 * PADDING) {
    throw new RangeError(`chart height must be finite and greater than ${2 * PADDING}`);
  }
  for (const value of values) {
    if (!Number.isFinite(value) || value < 0) {
      throw new RangeError("noise values must be finite and non-negative");
    }
  }
  const count = values.length;
  if (count === 0) {
    return [];
  }
  if (count === 1) {
    return [{ x: width / 2, y: height / 2 }];
  }
  const logs = values.map((value) => Math.log10(Math.max(value, NOISE_FLOOR)));
  const low = logs.reduce((min, log) => Math.min(min, log), Number.POSITIVE_INFINITY);
  const high = logs.reduce((max, log) => Math.max(max, log), Number.NEGATIVE_INFINITY);
  const span = high - low;
  const innerHeight = height - 2 * PADDING;
  return logs.map((log, index) => {
    const fraction = span > 0 ? (log - low) / span : 0.5;
    return {
      x: (index * width) / (count - 1),
      y: PADDING + (1 - fraction) * innerHeight,
    };
  });
}

/**
 * Formats points as the `points` attribute of an SVG `polyline`, with two
 * decimals per coordinate.
 */
export function polylineAttribute(points: readonly Point[]): string {
  return points.map((point) => `${point.x.toFixed(2)},${point.y.toFixed(2)}`).join(" ");
}
