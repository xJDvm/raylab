import type { Vec3 } from "./vec3.js";

/**
 * Throws a `RangeError` naming `label` unless every component of `v` is
 * finite. Used by constructors that accept caller-supplied geometry.
 *
 * @throws {RangeError} if any component is NaN or infinite.
 */
export function assertFiniteVec(v: Vec3, label: string): void {
  if (!Number.isFinite(v.x) || !Number.isFinite(v.y) || !Number.isFinite(v.z)) {
    throw new RangeError(`${label} must have finite components`);
  }
}
