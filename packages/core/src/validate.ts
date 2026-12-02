/**
 * Throws a `RangeError` naming `name` unless `value` is an integer in
 * `[min, max]`. Non-numbers, NaN and infinities are rejected as well.
 *
 * @throws {RangeError} if `value` is not an integer in `[min, max]`.
 */
export function assertInteger(value: number, name: string, min: number, max: number): void {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${name} must be an integer in [${min}, ${max}]`);
  }
}
