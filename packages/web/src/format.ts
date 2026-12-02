/**
 * Formatting and parsing helpers of the viewer. They have no DOM dependency, so
 * they are unit-tested in Node.
 */

/** Dash shown where a value does not exist yet. */
const EMPTY = "–";

/** Longest text accepted by {@link parseIntegerInput}, in characters. */
const MAX_INTEGER_TEXT = 12;

/** Largest image side accepted by {@link parseSize}, in pixels. */
const MAX_SIDE = 4096;

const INTEGER_TEXT = /^[0-9]+$/;
const SIZE_TEXT = /^([0-9]{1,4})x([0-9]{1,4})$/;

/** Progress of a job after one pass, as shown in the progress line. */
export interface PassProgress {
  /** Index of the pass that just completed, in `[0, passes)`. */
  readonly pass: number;
  /** Number of passes of the job. */
  readonly passes: number;
  /** Samples per pixel accumulated so far. */
  readonly spp: number;
  /** Wall-clock time of the pass, in milliseconds. */
  readonly ms: number;
}

/**
 * Progress line of the viewer, for example `pass 3/16 · 12 spp · 240 ms`. The
 * pass index is shown one-based.
 *
 * @throws {RangeError} if `pass` is not in `[0, passes)`, or a count or time is
 *   not a finite non-negative number.
 */
export function formatPassLine(progress: PassProgress): string {
  const { pass, passes, spp, ms } = progress;
  requireInteger("passes", passes, 1, Number.MAX_SAFE_INTEGER);
  requireInteger("pass", pass, 0, passes - 1);
  requireInteger("spp", spp, 0, Number.MAX_SAFE_INTEGER);
  if (!Number.isFinite(ms) || ms < 0) {
    throw new RangeError("ms must be a finite non-negative number");
  }
  return `pass ${pass + 1}/${passes} · ${spp} spp · ${Math.round(ms)} ms`;
}

/**
 * Noise value with three significant digits, or a dash when there is none yet
 * (the first pass has no noise estimate).
 *
 * @throws {RangeError} if `noise` is neither `null` nor a finite non-negative number.
 */
export function formatNoise(noise: number | null): string {
  if (noise === null) {
    return EMPTY;
  }
  if (!Number.isFinite(noise) || noise < 0) {
    throw new RangeError("noise must be a finite non-negative number");
  }
  return noise.toPrecision(3);
}

/**
 * Parses a whole number typed into a form field.
 *
 * @param label name of the field, used in the error message.
 * @param raw the field text; surrounding spaces are ignored.
 * @param min smallest accepted value.
 * @param max largest accepted value.
 * @returns the integer value.
 * @throws {RangeError} if the text is not an integer in `[min, max]`.
 */
export function parseIntegerInput(label: string, raw: string, min: number, max: number): number {
  const text = raw.trim();
  const value =
    text.length <= MAX_INTEGER_TEXT && INTEGER_TEXT.test(text) ? Number(text) : Number.NaN;
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new RangeError(`${label} must be a whole number from ${min} to ${max}`);
  }
  return value;
}

/**
 * Parses an image size preset such as `320x240`.
 *
 * @throws {RangeError} if the text is not `WIDTHxHEIGHT` with both sides in `[1, 4096]`.
 */
export function parseSize(raw: string): { readonly width: number; readonly height: number } {
  const match = SIZE_TEXT.exec(raw);
  const width = Number(match?.[1]);
  const height = Number(match?.[2]);
  if (match === null || width < 1 || height < 1 || width > MAX_SIDE || height > MAX_SIDE) {
    throw new RangeError(`size must look like 320x240, with sides up to ${MAX_SIDE}`);
  }
  return { width, height };
}

/** Checks that `value` is an integer in `[min, max]`. */
function requireInteger(name: string, value: number, min: number, max: number): void {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new RangeError(`${name} must be an integer from ${min} to ${max}`);
  }
}
