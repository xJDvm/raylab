import { assertFiniteVec } from "./finite.js";
import { Ray } from "./ray.js";
import { Vec3 } from "./vec3.js";

/**
 * Parameter interval `[enter, exit]` for which the ray lies inside the slab
 * `[lo, hi]` on one axis, or `null` when the ray is parallel to the slab and
 * outside it.
 *
 * `inv` is never computed for a zero direction component: such a component
 * constrains the ray only through its origin. Products `0 · ∞` are avoided by
 * mapping a zero numerator to parameter `0`, which is the exact limit.
 */
function slab(o: number, d: number, lo: number, hi: number): [number, number] | null {
  if (d === 0) {
    return o >= lo && o <= hi ? [-Infinity, Infinity] : null;
  }
  const inv = 1 / d;
  const t0 = scaledParameter(lo - o, inv);
  const t1 = scaledParameter(hi - o, inv);
  return t0 <= t1 ? [t0, t1] : [t1, t0];
}

/** `num · inv` with the convention `0 · ∞ = 0` (no NaN). */
function scaledParameter(num: number, inv: number): number {
  return num === 0 ? 0 : num * inv;
}

/**
 * Axis-aligned bounding box `[min, max]` in world space. Degenerate boxes
 * (zero extent on one or more axes) are valid, e.g. for axis-aligned
 * triangles.
 */
export class AABB {
  /** Corner with the smallest coordinate on every axis. */
  readonly min: Vec3;
  /** Corner with the largest coordinate on every axis. */
  readonly max: Vec3;

  /**
   * @throws {RangeError} if a corner has a non-finite component or `min`
   *   exceeds `max` on some axis.
   */
  constructor(min: Vec3, max: Vec3) {
    assertFiniteVec(min, "AABB min");
    assertFiniteVec(max, "AABB max");
    if (min.x > max.x || min.y > max.y || min.z > max.z) {
      throw new RangeError("AABB min must not exceed max on any axis");
    }
    this.min = min;
    this.max = max;
  }

  /** Smallest box containing both `this` and `o`. */
  union(o: AABB): AABB {
    return new AABB(
      new Vec3(
        Math.min(this.min.x, o.min.x),
        Math.min(this.min.y, o.min.y),
        Math.min(this.min.z, o.min.z),
      ),
      new Vec3(
        Math.max(this.max.x, o.max.x),
        Math.max(this.max.y, o.max.y),
        Math.max(this.max.z, o.max.z),
      ),
    );
  }

  /** Total surface area `2 (dx·dy + dy·dz + dz·dx)` of the box. */
  surfaceArea(): number {
    const dx = this.max.x - this.min.x;
    const dy = this.max.y - this.min.y;
    const dz = this.max.z - this.min.z;
    return 2 * (dx * dy + dy * dz + dz * dx);
  }

  /**
   * Slab test of `ray` against the box, restricted to `[tMin, tMax]`.
   *
   * Boundary contact counts as a hit (closed box), so a ray grazing a face is
   * reported. A ray starting inside the box enters at `tMin`.
   *
   * @returns the entry parameter `t'`, clamped to `tMin`, or `null` if the
   *   ray misses the box within the interval.
   */
  hit(ray: Ray, tMin: number, tMax: number): number | null {
    const o = ray.origin;
    const d = ray.dir;
    const sx = slab(o.x, d.x, this.min.x, this.max.x);
    const sy = slab(o.y, d.y, this.min.y, this.max.y);
    const sz = slab(o.z, d.z, this.min.z, this.max.z);
    if (sx === null || sy === null || sz === null) {
      return null;
    }
    const enter = Math.max(tMin, sx[0], sy[0], sz[0]);
    const exit = Math.min(tMax, sx[1], sy[1], sz[1]);
    return enter <= exit ? enter : null;
  }
}
