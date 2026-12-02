import { describe, expect, it } from "vitest";

import { Ray, Vec3 } from "../src/index.js";

describe("Ray", () => {
  it("at(t) walks along the direction from the origin", () => {
    const ray = new Ray(new Vec3(1, 2, 3), new Vec3(0, 0, -2));
    expect(ray.at(0)).toEqual(new Vec3(1, 2, 3));
    expect(ray.at(0.5)).toEqual(new Vec3(1, 2, 2));
    expect(ray.at(-1)).toEqual(new Vec3(1, 2, 5));
  });

  it("defaults to the interval [0, Infinity)", () => {
    const ray = new Ray(new Vec3(0, 0, 0), new Vec3(1, 0, 0));
    expect(ray.tMin).toBe(0);
    expect(ray.tMax).toBe(Infinity);
  });

  it("accepts an explicit interval", () => {
    const ray = new Ray(new Vec3(0, 0, 0), new Vec3(1, 0, 0), 1e-4, 10);
    expect(ray.tMin).toBe(1e-4);
    expect(ray.tMax).toBe(10);
  });

  it("accepts a degenerate interval where tMin equals tMax", () => {
    expect(() => new Ray(new Vec3(0, 0, 0), new Vec3(1, 0, 0), 2, 2)).not.toThrow();
  });

  it("rejects tMin greater than tMax and NaN bounds", () => {
    const o = new Vec3(0, 0, 0);
    const d = new Vec3(1, 0, 0);
    expect(() => new Ray(o, d, 2, 1)).toThrow(RangeError);
    expect(() => new Ray(o, d, NaN, 1)).toThrow(RangeError);
    expect(() => new Ray(o, d, 0, NaN)).toThrow(RangeError);
  });
});
