import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { AABB, Ray, Vec3 } from "../src/index.js";

const unitBox = new AABB(new Vec3(0, 0, 0), new Vec3(1, 1, 1));

describe("AABB construction and geometry", () => {
  it("rejects min greater than max on any axis and non-finite corners", () => {
    expect(() => new AABB(new Vec3(1, 0, 0), new Vec3(0, 1, 1))).toThrow(RangeError);
    expect(() => new AABB(new Vec3(0, 0, 2), new Vec3(1, 1, 1))).toThrow(RangeError);
    expect(() => new AABB(new Vec3(NaN, 0, 0), new Vec3(1, 1, 1))).toThrow(RangeError);
    expect(() => new AABB(new Vec3(0, 0, 0), new Vec3(1, Infinity, 1))).toThrow(RangeError);
  });

  it("accepts a flat box with zero extent on an axis", () => {
    expect(() => new AABB(new Vec3(0, 0, 0), new Vec3(1, 1, 0))).not.toThrow();
  });

  it("surface area of a unit cube is 6 and of a 1x2x3 box is 22", () => {
    expect(unitBox.surfaceArea()).toBe(6);
    const box = new AABB(new Vec3(0, 0, 0), new Vec3(1, 2, 3));
    expect(box.surfaceArea()).toBe(22);
  });

  it("union is the smallest box containing both operands", () => {
    const a = new AABB(new Vec3(0, 0, 0), new Vec3(1, 1, 1));
    const b = new AABB(new Vec3(-2, 0.5, 0), new Vec3(0.5, 3, 0.25));
    const u = a.union(b);
    expect(u.min).toEqual(new Vec3(-2, 0, 0));
    expect(u.max).toEqual(new Vec3(1, 3, 1));
    expect(a.union(a).min).toEqual(a.min);
  });
});

describe("AABB.hit", () => {
  it("reports the entry parameter of a head-on ray", () => {
    const ray = new Ray(new Vec3(0.5, 0.5, -3), new Vec3(0, 0, 1));
    expect(unitBox.hit(ray, 0, Infinity)).toBeCloseTo(3, 12);
  });

  it("clamps the entry to tMin when the ray starts inside the box", () => {
    const ray = new Ray(new Vec3(0.5, 0.5, 0.5), new Vec3(1, 0, 0));
    expect(unitBox.hit(ray, 0, Infinity)).toBe(0);
    expect(unitBox.hit(ray, 0.25, Infinity)).toBe(0.25);
  });

  it("misses when the box lies behind the ray or beyond tMax", () => {
    const behind = new Ray(new Vec3(0.5, 0.5, 3), new Vec3(0, 0, 1));
    expect(unitBox.hit(behind, 0, Infinity)).toBeNull();
    const front = new Ray(new Vec3(0.5, 0.5, -3), new Vec3(0, 0, 1));
    expect(unitBox.hit(front, 0, 2.5)).toBeNull();
  });

  it("returns null for an empty interval", () => {
    const ray = new Ray(new Vec3(0.5, 0.5, -3), new Vec3(0, 0, 1));
    expect(unitBox.hit(ray, 5, 1)).toBeNull();
  });

  it("handles axis-aligned rays with zero direction components without NaN", () => {
    // Origin inside the slabs of x and y, moving along z.
    const along = new Ray(new Vec3(0.5, 0.5, -1), new Vec3(0, 0, 1));
    expect(unitBox.hit(along, 0, Infinity)).toBeCloseTo(1, 12);
    // Same x and y but outside the y slab: a zero component must reject it.
    const outside = new Ray(new Vec3(0.5, 2, -1), new Vec3(0, 0, 1));
    expect(unitBox.hit(outside, 0, Infinity)).toBeNull();
  });

  it("treats a ray on the boundary plane of a zero-direction slab as inside", () => {
    // x = 0 is the min face; dir.x = 0 keeps the ray on that closed face.
    const ray = new Ray(new Vec3(0, 0.5, -1), new Vec3(0, 0, 1));
    expect(unitBox.hit(ray, 0, Infinity)).toBeCloseTo(1, 12);
  });

  it("handles a zero direction vector without NaN", () => {
    const inside = new Ray(new Vec3(0.5, 0.5, 0.5), new Vec3(0, 0, 0));
    expect(unitBox.hit(inside, 0, Infinity)).toBe(0);
    const outside = new Ray(new Vec3(2, 0.5, 0.5), new Vec3(0, 0, 0));
    expect(unitBox.hit(outside, 0, Infinity)).toBeNull();
  });

  it("hits a degenerate flat box from above", () => {
    const flat = new AABB(new Vec3(0, 0, 0), new Vec3(1, 1, 0));
    const ray = new Ray(new Vec3(0.5, 0.5, 2), new Vec3(0, 0, -1));
    expect(flat.hit(ray, 0, Infinity)).toBeCloseTo(2, 12);
  });

  it("returns an entry within the interval and a point inside the box", () => {
    const coord = fc.double({ min: -4, max: 4, noNaN: true, noDefaultInfinity: true });
    const vec = fc.tuple(coord, coord, coord).map(([x, y, z]) => new Vec3(x, y, z));
    const boxArb = fc.tuple(vec, vec).map(([p, q]) => {
      const min = new Vec3(Math.min(p.x, q.x), Math.min(p.y, q.y), Math.min(p.z, q.z));
      const max = new Vec3(Math.max(p.x, q.x), Math.max(p.y, q.y), Math.max(p.z, q.z));
      return new AABB(min, max);
    });
    const dirArb = vec.filter((v) => v.length() > 0.1);
    fc.assert(
      fc.property(boxArb, vec, dirArb, (box, origin, dir) => {
        const ray = new Ray(origin, dir);
        const t = box.hit(ray, 0, 100);
        if (t === null) {
          return;
        }
        expect(t).toBeGreaterThanOrEqual(0);
        expect(t).toBeLessThanOrEqual(100);
        const p = ray.at(t);
        const tol = 1e-9 * (1 + Math.abs(t));
        for (const axis of ["x", "y", "z"] as const) {
          expect(p[axis]).toBeGreaterThanOrEqual(box.min[axis] - tol);
          expect(p[axis]).toBeLessThanOrEqual(box.max[axis] + tol);
        }
      }),
      { numRuns: 200 },
    );
  });
});
