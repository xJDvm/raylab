import { AABB } from "./aabb.js";
import { assertFiniteVec } from "./finite.js";
import { Ray } from "./ray.js";
import { Vec3 } from "./vec3.js";

/**
 * Relative tolerance under which a ray counts as parallel to a surface. It is
 * scaled by the length of the ray direction (and, for triangles, the edge
 * lengths), so the test does not depend on the units of the scene.
 */
const PARALLEL_EPS = 1e-12;

/**
 * Tolerance on barycentric coordinates in the triangle test. Rays through a
 * shared edge or vertex are accepted by both neighbouring triangles, so a
 * mesh does not show cracks.
 */
const BARY_EPS = 1e-9;

/** `primId` of a hit returned by a shape; the container assigns the index. */
const UNASSIGNED_PRIM = -1;

/** Closest intersection of a ray with a primitive. */
export interface Hit {
  /** Ray parameter of the intersection, strictly inside the ray interval. */
  readonly t: number;
  /** World-space intersection point `ray.at(t)`. */
  readonly point: Vec3;
  /** Unit surface normal, facing against the incoming ray. */
  readonly normal: Vec3;
  /** True when the ray meets the side the outward normal points to. */
  readonly frontFace: boolean;
  /** Index of the material used to shade the hit. */
  readonly materialId: number;
  /** Index of the primitive; `-1` until a container such as a BVH assigns it. */
  readonly primId: number;
}

/**
 * Builds a hit from the parameter, the point and the outward unit normal of
 * the surface, orienting the normal against the ray.
 */
function buildHit(
  dir: Vec3,
  t: number,
  point: Vec3,
  outward: Vec3,
  materialId: number,
): Hit {
  const frontFace = dir.dot(outward) < 0;
  return {
    t,
    point,
    normal: frontFace ? outward : outward.neg(),
    frontFace,
    materialId,
    primId: UNASSIGNED_PRIM,
  };
}

/** True when `t` lies strictly inside the open interval `(tMin, tMax)` of `ray`. */
function inRange(ray: Ray, t: number): boolean {
  return t > ray.tMin && t < ray.tMax;
}

/** @throws {RangeError} unless `materialId` is a non-negative integer. */
function assertMaterialId(materialId: number): void {
  if (!Number.isInteger(materialId) || materialId < 0) {
    throw new RangeError("materialId must be a non-negative integer");
  }
}

/** Sphere with a finite centre and a positive finite radius. */
export class Sphere {
  /** Centre of the sphere. */
  readonly center: Vec3;
  /** Radius, strictly positive. */
  readonly radius: number;
  /** Index of the material of the surface. */
  readonly materialId: number;

  /**
   * @throws {RangeError} if the centre is not finite, the radius is not a
   *   positive finite number, or `materialId` is invalid.
   */
  constructor(center: Vec3, radius: number, materialId: number) {
    assertFiniteVec(center, "sphere centre");
    if (!(radius > 0) || !Number.isFinite(radius)) {
      throw new RangeError("sphere radius must be a positive finite number");
    }
    assertMaterialId(materialId);
    this.center = center;
    this.radius = radius;
    this.materialId = materialId;
  }

  /**
   * Nearest intersection of `ray` inside its open interval. A ray that starts
   * inside the sphere reports the exit point, with `frontFace` false.
   *
   * Roots are computed with the numerically stable form
   * `q = -(h + sign(h)√disc)`, `t0 = q/a`, `t1 = c/q`, which avoids the
   * cancellation of the textbook formula when `c` is small.
   */
  intersect(ray: Ray): Hit | null {
    const dir = ray.dir;
    const a = dir.lengthSquared();
    if (a === 0) {
      return null;
    }
    const oc = ray.origin.sub(this.center);
    const h = oc.dot(dir);
    const c = oc.lengthSquared() - this.radius * this.radius;
    const disc = h * h - a * c;
    if (disc < 0) {
      return null;
    }
    const sq = Math.sqrt(disc);
    const q = h >= 0 ? -(h + sq) : sq - h;
    if (q === 0) {
      return null;
    }
    const r0 = q / a;
    const r1 = c / q;
    const near = Math.min(r0, r1);
    const far = Math.max(r0, r1);
    const t = inRange(ray, near) ? near : inRange(ray, far) ? far : null;
    if (t === null) {
      return null;
    }
    const point = ray.at(t);
    const outward = point.sub(this.center).scale(1 / this.radius);
    return buildHit(dir, t, point, outward, this.materialId);
  }

  /** Axis-aligned box `[centre - r, centre + r]` enclosing the sphere. */
  bounds(): AABB {
    const r = new Vec3(this.radius, this.radius, this.radius);
    return new AABB(this.center.sub(r), this.center.add(r));
  }
}

/**
 * Infinite plane through `point` with unit normal `normal`. Planes are not
 * bounded, so they are kept outside the BVH.
 */
export class Plane {
  /** A point on the plane. */
  readonly point: Vec3;
  /** Unit normal of the plane. */
  readonly normal: Vec3;
  /** Index of the material of the surface. */
  readonly materialId: number;

  /**
   * The normal is normalised on construction.
   *
   * @throws {RangeError} if `point` is not finite, `normal` is zero or not
   *   finite, or `materialId` is invalid.
   */
  constructor(point: Vec3, normal: Vec3, materialId: number) {
    assertFiniteVec(point, "plane point");
    assertMaterialId(materialId);
    this.point = point;
    this.normal = normal.normalize();
    this.materialId = materialId;
  }

  /**
   * Intersection of `ray` with the plane inside its open interval, or `null`
   * when the ray is parallel to the plane (including a zero direction).
   */
  intersect(ray: Ray): Hit | null {
    const denom = this.normal.dot(ray.dir);
    if (Math.abs(denom) <= PARALLEL_EPS * Math.sqrt(ray.dir.lengthSquared())) {
      return null;
    }
    const t = this.point.sub(ray.origin).dot(this.normal) / denom;
    if (!inRange(ray, t)) {
      return null;
    }
    return buildHit(ray.dir, t, ray.at(t), this.normal, this.materialId);
  }
}

/**
 * Triangle `a, b, c` intersected with the Möller–Trumbore algorithm. The
 * geometric normal is `(b - a) × (c - a)` normalised, so the winding order
 * decides which side is the front face.
 */
export class Triangle {
  /** First vertex. */
  readonly a: Vec3;
  /** Second vertex. */
  readonly b: Vec3;
  /** Third vertex. */
  readonly c: Vec3;
  /** Index of the material of the surface. */
  readonly materialId: number;
  /** Edge `b - a`, cached for the intersection test. */
  private readonly e1: Vec3;
  /** Edge `c - a`, cached for the intersection test. */
  private readonly e2: Vec3;
  /** Unit geometric normal, cached for the intersection test. */
  private readonly unitNormal: Vec3;

  /**
   * @throws {RangeError} if a vertex is not finite, the triangle is
   *   degenerate (zero or non-finite area), or `materialId` is invalid.
   */
  constructor(a: Vec3, b: Vec3, c: Vec3, materialId: number) {
    assertFiniteVec(a, "triangle vertex a");
    assertFiniteVec(b, "triangle vertex b");
    assertFiniteVec(c, "triangle vertex c");
    assertMaterialId(materialId);
    this.a = a;
    this.b = b;
    this.c = c;
    this.materialId = materialId;
    this.e1 = b.sub(a);
    this.e2 = c.sub(a);
    this.unitNormal = this.e1.cross(this.e2).normalize();
  }

  /**
   * Intersection of `ray` with the triangle inside its open interval. Hits on
   * the boundary (edges and vertices) are accepted within `BARY_EPS`.
   */
  intersect(ray: Ray): Hit | null {
    const p = ray.dir.cross(this.e2);
    const det = this.e1.dot(p);
    // |det| = |e1|·|dir|·|e2|·|cos θ|, so compare the cosine against the tolerance.
    const e1Sq = this.e1.lengthSquared();
    const e2Sq = this.e2.lengthSquared();
    if (det * det <= PARALLEL_EPS * PARALLEL_EPS * ray.dir.lengthSquared() * e1Sq * e2Sq) {
      return null;
    }
    const invDet = 1 / det;
    const s = ray.origin.sub(this.a);
    const u = s.dot(p) * invDet;
    if (u < -BARY_EPS || u > 1 + BARY_EPS) {
      return null;
    }
    const q = s.cross(this.e1);
    const v = ray.dir.dot(q) * invDet;
    if (v < -BARY_EPS || u + v > 1 + BARY_EPS) {
      return null;
    }
    const t = this.e2.dot(q) * invDet;
    if (!inRange(ray, t)) {
      return null;
    }
    return buildHit(ray.dir, t, ray.at(t), this.unitNormal, this.materialId);
  }

  /**
   * Axis-aligned box around the three vertices, padded by the slack that
   * `BARY_EPS` allows. Every hit accepted by `intersect` then lies inside the
   * box, which is what invariant G2 requires.
   */
  bounds(): AABB {
    const longestEdge = Math.max(this.e1.length(), this.e2.length(), this.c.sub(this.b).length());
    // Barycentric slack δ displaces a point by at most δ(|e1| + |e2|) ≤ 2δ·longestEdge per axis.
    const pad = 2 * BARY_EPS * longestEdge;
    const p = new Vec3(pad, pad, pad);
    return new AABB(
      new Vec3(
        Math.min(this.a.x, this.b.x, this.c.x),
        Math.min(this.a.y, this.b.y, this.c.y),
        Math.min(this.a.z, this.b.z, this.c.z),
      ).sub(p),
      new Vec3(
        Math.max(this.a.x, this.b.x, this.c.x),
        Math.max(this.a.y, this.b.y, this.c.y),
        Math.max(this.a.z, this.b.z, this.c.z),
      ).add(p),
    );
  }
}
