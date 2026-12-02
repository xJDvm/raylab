import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { EPS, Plane, Ray, Sphere, Triangle, Vec3, type Hit } from "../src/index.js";

const ORIGIN = new Vec3(0, 0, 0);
const X = new Vec3(1, 0, 0);
const Y = new Vec3(0, 1, 0);
const Z = new Vec3(0, 0, 1);

/** Asserts that every numeric field of a hit is finite. */
function expectFiniteHit(hit: Hit): void {
  expect(Number.isFinite(hit.t)).toBe(true);
  for (const v of [hit.point, hit.normal]) {
    expect(Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)).toBe(true);
  }
}

describe("Sphere", () => {
  const unit = new Sphere(ORIGIN, 1, 7);

  it("hits from outside at the near root with a front-facing normal", () => {
    const ray = new Ray(new Vec3(0, 0, -5), Z, EPS);
    const hit = unit.intersect(ray);
    expect(hit).not.toBeNull();
    expect(hit!.t).toBeCloseTo(4, 12);
    expect(hit!.point.nearlyEquals(new Vec3(0, 0, -1), 1e-12)).toBe(true);
    expect(hit!.normal.nearlyEquals(new Vec3(0, 0, -1), 1e-12)).toBe(true);
    expect(hit!.frontFace).toBe(true);
    expect(hit!.materialId).toBe(7);
    expect(hit!.primId).toBe(-1);
  });

  it("hits from inside at the exit point with a back-facing normal", () => {
    const ray = new Ray(ORIGIN, X, EPS);
    const hit = unit.intersect(ray);
    expect(hit).not.toBeNull();
    expect(hit!.t).toBeCloseTo(1, 12);
    expect(hit!.frontFace).toBe(false);
    expect(hit!.normal.nearlyEquals(new Vec3(-1, 0, 0), 1e-12)).toBe(true);
    expect(hit!.normal.dot(ray.dir)).toBeLessThan(0);
  });

  it("misses a ray pointing away or passing outside", () => {
    expect(unit.intersect(new Ray(new Vec3(0, 0, -5), new Vec3(0, 0, -1)))).toBeNull();
    expect(unit.intersect(new Ray(new Vec3(0, 2, -5), Z))).toBeNull();
  });

  it("respects the ray interval", () => {
    const ray = new Ray(new Vec3(0, 0, -5), Z, 0, 3.5);
    expect(unit.intersect(ray)).toBeNull();
    const inside = new Ray(new Vec3(0, 0, -5), Z, 4.5, Infinity);
    expect(unit.intersect(inside)!.t).toBeCloseTo(6, 12);
  });

  it("returns null without NaN for a zero direction", () => {
    expect(unit.intersect(new Ray(new Vec3(0, 0, -5), new Vec3(0, 0, 0)))).toBeNull();
    expect(unit.intersect(new Ray(ORIGIN, new Vec3(0, 0, 0)))).toBeNull();
  });

  it("handles an axis-aligned ray with zero components", () => {
    const hit = unit.intersect(new Ray(new Vec3(0, 0, -5), new Vec3(0, 0, 1), EPS));
    expect(hit).not.toBeNull();
    expectFiniteHit(hit!);
  });

  it("validates its constructor arguments", () => {
    expect(() => new Sphere(ORIGIN, 0, 0)).toThrow(RangeError);
    expect(() => new Sphere(ORIGIN, -1, 0)).toThrow(RangeError);
    expect(() => new Sphere(ORIGIN, Infinity, 0)).toThrow(RangeError);
    expect(() => new Sphere(new Vec3(NaN, 0, 0), 1, 0)).toThrow(RangeError);
    expect(() => new Sphere(ORIGIN, 1, -1)).toThrow(RangeError);
    expect(() => new Sphere(ORIGIN, 1, 0.5)).toThrow(RangeError);
  });

  it("bounds enclose the sphere", () => {
    const box = new Sphere(new Vec3(1, 2, 3), 0.5, 0).bounds();
    expect(box.min).toEqual(new Vec3(0.5, 1.5, 2.5));
    expect(box.max).toEqual(new Vec3(1.5, 2.5, 3.5));
  });
});

describe("Plane", () => {
  const floor = new Plane(ORIGIN, new Vec3(0, 2, 0), 3);

  it("normalises its normal", () => {
    expect(floor.normal.nearlyEquals(Y, 1e-15)).toBe(true);
  });

  it("returns null for a ray parallel to the plane", () => {
    expect(floor.intersect(new Ray(new Vec3(0, 1, 0), X))).toBeNull();
    expect(floor.intersect(new Ray(new Vec3(0, 1, 0), new Vec3(1, 0, 1)))).toBeNull();
  });

  it("returns null for a zero direction without NaN", () => {
    expect(floor.intersect(new Ray(new Vec3(0, 1, 0), new Vec3(0, 0, 0)))).toBeNull();
  });

  it("hits from above with a front-facing normal", () => {
    const hit = floor.intersect(new Ray(new Vec3(0.5, 3, 0), new Vec3(0, -1, 0)));
    expect(hit).not.toBeNull();
    expect(hit!.t).toBeCloseTo(3, 12);
    expect(hit!.point.nearlyEquals(new Vec3(0.5, 0, 0), 1e-12)).toBe(true);
    expect(hit!.frontFace).toBe(true);
    expect(hit!.normal.nearlyEquals(Y, 1e-12)).toBe(true);
  });

  it("hits from below with a back-facing normal", () => {
    const hit = floor.intersect(new Ray(new Vec3(0, -2, 0), Y));
    expect(hit!.t).toBeCloseTo(2, 12);
    expect(hit!.frontFace).toBe(false);
    expect(hit!.normal.nearlyEquals(new Vec3(0, -1, 0), 1e-12)).toBe(true);
  });

  it("misses when the plane is behind the ray or outside the interval", () => {
    expect(floor.intersect(new Ray(new Vec3(0, 3, 0), Y))).toBeNull();
    expect(floor.intersect(new Ray(new Vec3(0, 3, 0), new Vec3(0, -1, 0), 0, 2))).toBeNull();
  });

  it("rejects a zero normal and a non-finite point", () => {
    expect(() => new Plane(ORIGIN, new Vec3(0, 0, 0), 0)).toThrow(RangeError);
    expect(() => new Plane(new Vec3(NaN, 0, 0), Y, 0)).toThrow(RangeError);
  });
});

describe("Triangle", () => {
  // Counter-clockwise seen from +z, so the geometric normal is +z.
  const tri = new Triangle(ORIGIN, X, Y, 4);

  it("hits the interior from the front", () => {
    const hit = tri.intersect(new Ray(new Vec3(0.2, 0.2, 1), new Vec3(0, 0, -1)));
    expect(hit).not.toBeNull();
    expect(hit!.t).toBeCloseTo(1, 12);
    expect(hit!.point.nearlyEquals(new Vec3(0.2, 0.2, 0), 1e-12)).toBe(true);
    expect(hit!.frontFace).toBe(true);
    expect(hit!.normal.nearlyEquals(Z, 1e-12)).toBe(true);
    expect(hit!.materialId).toBe(4);
  });

  it("reports a back-face hit with the normal turned towards the ray", () => {
    const hit = tri.intersect(new Ray(new Vec3(0.2, 0.2, -1), Z));
    expect(hit!.frontFace).toBe(false);
    expect(hit!.normal.nearlyEquals(new Vec3(0, 0, -1), 1e-12)).toBe(true);
  });

  it("misses points outside the triangle", () => {
    expect(tri.intersect(new Ray(new Vec3(0.8, 0.8, 1), new Vec3(0, 0, -1)))).toBeNull();
    expect(tri.intersect(new Ray(new Vec3(-0.1, 0.5, 1), new Vec3(0, 0, -1)))).toBeNull();
  });

  it("returns null for a ray parallel to the triangle plane", () => {
    expect(tri.intersect(new Ray(new Vec3(-1, 0.2, 0), X))).toBeNull();
    expect(tri.intersect(new Ray(new Vec3(0.2, 0.2, 1), new Vec3(1, 1, 0)))).toBeNull();
  });

  it("hits a ray aimed exactly at an edge midpoint", () => {
    // Edge a-b lies on y = 0 between (0,0,0) and (1,0,0); its midpoint is (0.5,0,0).
    const hit = tri.intersect(new Ray(new Vec3(0.5, 0, 1), new Vec3(0, 0, -1)));
    expect(hit).not.toBeNull();
    expect(hit!.t).toBeCloseTo(1, 12);
    expect(hit!.point.nearlyEquals(new Vec3(0.5, 0, 0), 1e-12)).toBe(true);
  });

  it("hits a ray aimed at a vertex", () => {
    const hit = tri.intersect(new Ray(new Vec3(1, 0, 1), new Vec3(0, 0, -1)));
    expect(hit).not.toBeNull();
    expect(hit!.point.nearlyEquals(X, 1e-12)).toBe(true);
  });

  it("never leaves a gap along the shared diagonal of a quad", () => {
    // Two triangles split the unit square along the diagonal a-c.
    const a = new Vec3(0, 0, 0);
    const b = new Vec3(1, 0, 0);
    const c = new Vec3(1, 1, 0);
    const d = new Vec3(0, 1, 0);
    const t1 = new Triangle(a, b, c, 0);
    const t2 = new Triangle(a, c, d, 0);
    fc.assert(
      fc.property(fc.double({ min: 0.001, max: 0.999, noNaN: true }), (s) => {
        const ray = new Ray(new Vec3(s, s, 1), new Vec3(0, 0, -1));
        expect(t1.intersect(ray) !== null || t2.intersect(ray) !== null).toBe(true);
      }),
      { numRuns: 200 },
    );
  });

  it("returns null without NaN for a zero direction and handles axis rays", () => {
    expect(tri.intersect(new Ray(new Vec3(0.2, 0.2, 1), new Vec3(0, 0, 0)))).toBeNull();
    const hit = tri.intersect(new Ray(new Vec3(0.2, 0.2, 1), new Vec3(0, 0, -1)));
    expectFiniteHit(hit!);
  });

  it("rejects degenerate and non-finite triangles", () => {
    expect(() => new Triangle(ORIGIN, X, new Vec3(2, 0, 0), 0)).toThrow(RangeError);
    expect(() => new Triangle(ORIGIN, X, new Vec3(NaN, 1, 0), 0)).toThrow(RangeError);
    expect(() => new Triangle(ORIGIN, X, Y, 1.5)).toThrow(RangeError);
  });

  it("bounds contain the vertices with only a tiny barycentric pad", () => {
    const box = new Triangle(new Vec3(0, 2, -1), new Vec3(3, 0, 0), new Vec3(1, 1, 4), 0).bounds();
    expect(box.min.nearlyEquals(new Vec3(0, 0, -1), 1e-6)).toBe(true);
    expect(box.max.nearlyEquals(new Vec3(3, 2, 4), 1e-6)).toBe(true);
    expect(box.min.x).toBeLessThan(0);
    expect(box.max.z).toBeGreaterThan(4);
  });

  it("a ray grazing a flat triangle's edge still hits its box (G2 slack)", () => {
    // Triangle in the plane x = 0. The ray meets it at z ≈ -1e-294, just below
    // the exact edge a-b, which only the barycentric slack accepts.
    const flat = new Triangle(ORIGIN, new Vec3(0, 0, 0.01), new Vec3(0, -10, 0), 0);
    const ray = new Ray(new Vec3(-1e-300, 0, 0), new Vec3(1e-6, 0, -1), 0, 1);
    const hit = flat.intersect(ray);
    expect(hit).not.toBeNull();
    expect(flat.bounds().hit(ray, ray.tMin, ray.tMax)).not.toBeNull();
  });
});

describe("intersection invariants", () => {
  const coord = fc.double({ min: -10, max: 10, noNaN: true, noDefaultInfinity: true });
  const vec = fc.tuple(coord, coord, coord).map(([x, y, z]) => new Vec3(x, y, z));
  const unitVec = vec
    .filter((v) => v.length() >= 0.1)
    .map((v) => v.normalize());
  const rayArb = fc
    .tuple(
      vec,
      unitVec,
      fc.double({ min: 0, max: 5, noNaN: true, noDefaultInfinity: true }),
      fc.oneof(
        fc.constant(Infinity),
        fc.double({ min: 0, max: 50, noNaN: true, noDefaultInfinity: true }),
      ),
    )
    .map(([o, d, tMin, span]) => new Ray(o, d, tMin, tMin + span));
  const sphereArb = fc
    .tuple(vec, fc.double({ min: 0.1, max: 5, noNaN: true, noDefaultInfinity: true }))
    .map(([c, r]) => new Sphere(c, r, 0));
  const triangleArb = fc
    .tuple(vec, vec, vec)
    .filter(([a, b, c]) => b.sub(a).cross(c.sub(a)).length() >= 0.1)
    .map(([a, b, c]) => new Triangle(a, b, c, 0));
  const planeArb = fc.tuple(vec, unitVec).map(([p, n]) => new Plane(p, n, 0));

  /** Absolute tolerance `1e-6 · scale` of invariant G1 and G2. */
  const tolerance = (...vs: Vec3[]): number =>
    1e-6 * (1 + Math.max(...vs.map((v) => Math.max(Math.abs(v.x), Math.abs(v.y), Math.abs(v.z)))));

  /** G1 for a hit: interval, finiteness, unit normal facing the ray. */
  function expectG1(hit: Hit, ray: Ray): void {
    expect(hit.t).toBeGreaterThan(ray.tMin);
    expect(hit.t).toBeLessThan(ray.tMax);
    expect(Number.isFinite(hit.t)).toBe(true);
    expect(Math.abs(hit.normal.length() - 1)).toBeLessThan(1e-9);
    expect(hit.normal.dot(ray.dir)).toBeLessThanOrEqual(0);
    expect(hit.point.nearlyEquals(ray.at(hit.t), 0)).toBe(true);
  }

  it("G1: sphere hits lie on the surface inside the interval", () => {
    fc.assert(
      fc.property(sphereArb, rayArb, (sphere, ray) => {
        const hit = sphere.intersect(ray);
        if (hit === null) {
          return;
        }
        expectG1(hit, ray);
        const tol = tolerance(sphere.center, hit.point);
        expect(Math.abs(hit.point.sub(sphere.center).length() - sphere.radius)).toBeLessThan(tol);
      }),
      { numRuns: 200 },
    );
  });

  it("G1: triangle hits lie on the plane and inside the triangle", () => {
    fc.assert(
      fc.property(triangleArb, rayArb, (tri, ray) => {
        const hit = tri.intersect(ray);
        if (hit === null) {
          return;
        }
        expectG1(hit, ray);
        const tol = tolerance(tri.a, tri.b, tri.c, hit.point);
        const n = tri.b.sub(tri.a).cross(tri.c.sub(tri.a)).normalize();
        expect(Math.abs(hit.point.sub(tri.a).dot(n))).toBeLessThan(tol);
        // Each edge must have the point on its inner side.
        for (const [p, q] of [[tri.a, tri.b], [tri.b, tri.c], [tri.c, tri.a]] as const) {
          const side = q.sub(p).cross(hit.point.sub(p)).dot(n);
          expect(side).toBeGreaterThanOrEqual(-tol * (1 + q.sub(p).length()));
        }
      }),
      { numRuns: 200 },
    );
  });

  it("G1: plane hits lie on the plane inside the interval", () => {
    fc.assert(
      fc.property(planeArb, rayArb, (plane, ray) => {
        const hit = plane.intersect(ray);
        if (hit === null) {
          return;
        }
        expectG1(hit, ray);
        const tol = tolerance(plane.point, hit.point);
        expect(Math.abs(hit.point.sub(plane.point).dot(plane.normal))).toBeLessThan(tol);
      }),
      { numRuns: 200 },
    );
  });

  it("G2: a sphere or triangle hit implies its bounds are hit no later", () => {
    fc.assert(
      fc.property(
        fc.oneof(sphereArb, triangleArb),
        rayArb,
        (shape, ray) => {
          const hit = shape.intersect(ray);
          if (hit === null) {
            return;
          }
          const entry = shape.bounds().hit(ray, ray.tMin, ray.tMax);
          expect(entry).not.toBeNull();
          const tol = tolerance(ray.origin, hit.point);
          expect(entry!).toBeLessThanOrEqual(hit.t + tol);
        },
      ),
      { numRuns: 200 },
    );
  });
});
