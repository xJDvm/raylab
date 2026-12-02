import { Vec3 } from "./vec3.js";

/**
 * Half-line `origin + t · dir` restricted to the parameter interval
 * `[tMin, tMax]`. `dir` need not be unit length.
 */
export class Ray {
  /** Starting point of the ray. */
  readonly origin: Vec3;
  /** Direction of travel. */
  readonly dir: Vec3;
  /** Smallest admissible parameter. */
  readonly tMin: number;
  /** Largest admissible parameter; may be `Infinity`. */
  readonly tMax: number;

  /**
   * @throws {RangeError} if `tMin` is NaN or greater than `tMax`.
   */
  constructor(origin: Vec3, dir: Vec3, tMin = 0, tMax = Infinity) {
    if (!(tMin <= tMax)) {
      throw new RangeError(`invalid ray interval [${tMin}, ${tMax}]`);
    }
    this.origin = origin;
    this.dir = dir;
    this.tMin = tMin;
    this.tMax = tMax;
  }

  /** Point on the ray at parameter `t`. */
  at(t: number): Vec3 {
    return this.origin.add(this.dir.scale(t));
  }
}
