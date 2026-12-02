import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { Camera, Rng, Vec3 } from "../src/index.js";

const ORIGIN = new Vec3(0, 0, 0);
const UP = new Vec3(0, 1, 0);
const TOL = 1e-9;

const coord = fc.double({ min: -10, max: 10, noNaN: true });
const vecArb = fc.tuple(coord, coord, coord).map(([x, y, z]) => new Vec3(x, y, z));
const vfovArb = fc.double({ min: 1, max: 179, noNaN: true });
const aspectArb = fc.double({ min: 0.1, max: 10, noNaN: true });
const unitArb = fc.double({ min: 0, max: 1, noNaN: true });
const seedArb = fc.integer({ min: 0, max: 0xffffffff });

describe("Camera", () => {
  it("the central ray points at `at` for a pinhole camera", () => {
    fc.assert(
      fc.property(vecArb, vecArb, vfovArb, aspectArb, seedArb, (from, at, vfovDeg, aspect, seed) => {
        const offset = at.sub(from);
        fc.pre(offset.length() > 0.1);
        const back = from.sub(at).normalize();
        fc.pre(UP.cross(back).length() > 0.1);
        const cam = new Camera({ from, at, up: UP, vfovDeg, aspect, aperture: 0 });
        const ray = cam.ray(0.5, 0.5, Rng.forPixel(seed, 0, 0, 0));
        expect(ray.dir.nearlyEquals(offset.normalize(), TOL)).toBe(true);
        expect(ray.origin.nearlyEquals(from, 0)).toBe(true);
      }),
      { numRuns: 200 },
    );
  });

  it("the central ray points at `at` regardless of an explicit focusDist", () => {
    const cam = new Camera({
      from: new Vec3(0, 0, 5),
      at: ORIGIN,
      up: UP,
      vfovDeg: 40,
      aspect: 1.5,
      aperture: 0,
      focusDist: 2,
    });
    const ray = cam.ray(0.5, 0.5, Rng.forPixel(1, 0, 0, 0));
    expect(ray.dir.nearlyEquals(new Vec3(0, 0, -1), TOL)).toBe(true);
  });

  it("with aperture 0 the origin is fixed at `from` for every sample", () => {
    const from = new Vec3(1, 2, 3);
    const cam = new Camera({ from, at: ORIGIN, up: UP, vfovDeg: 50, aspect: 1, aperture: 0 });
    fc.assert(
      fc.property(unitArb, unitArb, seedArb, (s, t, seed) => {
        const ray = cam.ray(s, t, Rng.forPixel(seed, 0, 0, 0));
        expect(ray.origin.nearlyEquals(from, 0)).toBe(true);
        expect(ray.dir.length()).toBeCloseTo(1, 12);
      }),
      { numRuns: 200 },
    );
  });

  it("maps image corners to the expected directions", () => {
    // Eye at (0,0,5) looking down -z with vfov 90: at the focus distance 5
    // the image half-height and half-width are both 5, so corners sit at (±5, ±5).
    const cam = new Camera({
      from: new Vec3(0, 0, 5),
      at: ORIGIN,
      up: UP,
      vfovDeg: 90,
      aspect: 1,
      aperture: 0,
    });
    const rng = Rng.forPixel(3, 0, 0, 0);
    expect(cam.ray(1, 1, rng).dir.nearlyEquals(new Vec3(1, 1, -1).normalize(), TOL)).toBe(true);
    expect(cam.ray(0, 0, rng).dir.nearlyEquals(new Vec3(-1, -1, -1).normalize(), TOL)).toBe(true);
  });

  it("respects the aspect ratio horizontally", () => {
    const cam = new Camera({
      from: new Vec3(0, 0, 5),
      at: ORIGIN,
      up: UP,
      vfovDeg: 90,
      aspect: 2,
      aperture: 0,
    });
    // Half-height 5, half-width 10: the right edge at mid height is (10, 0, 0).
    const ray = cam.ray(1, 0.5, Rng.forPixel(3, 0, 0, 0));
    expect(ray.dir.nearlyEquals(new Vec3(2, 0, -1).normalize(), TOL)).toBe(true);
  });

  it("points up for the top of the image", () => {
    const cam = new Camera({
      from: new Vec3(0, 0, 5),
      at: ORIGIN,
      up: UP,
      vfovDeg: 60,
      aspect: 1,
      aperture: 0,
    });
    const rng = Rng.forPixel(4, 0, 0, 0);
    expect(cam.ray(0.5, 1, rng).dir.y).toBeGreaterThan(0);
    expect(cam.ray(0.5, 0, rng).dir.y).toBeLessThan(0);
  });

  it("with aperture > 0 the origin stays on the lens disk", () => {
    const from = new Vec3(0, 0, 5);
    const aperture = 0.4;
    const cam = new Camera({ from, at: ORIGIN, up: UP, vfovDeg: 45, aspect: 1, aperture });
    fc.assert(
      fc.property(unitArb, unitArb, seedArb, (s, t, seed) => {
        const ray = cam.ray(s, t, Rng.forPixel(seed, 1, 2, 3));
        expect(ray.origin.sub(from).length()).toBeLessThanOrEqual(aperture / 2 + TOL);
        expect(ray.dir.length()).toBeCloseTo(1, 12);
      }),
      { numRuns: 200 },
    );
  });

  it("with aperture > 0 the central ray still passes through `at`", () => {
    fc.assert(
      fc.property(vecArb, vecArb, vfovArb, seedArb, (from, at, vfovDeg, seed) => {
        fc.pre(at.sub(from).length() > 0.1);
        fc.pre(UP.cross(from.sub(at).normalize()).length() > 0.1);
        const cam = new Camera({ from, at, up: UP, vfovDeg, aspect: 1, aperture: 0.5 });
        const ray = cam.ray(0.5, 0.5, Rng.forPixel(seed, 5, 6, 7));
        const toTarget = at.sub(ray.origin);
        const miss = toTarget.cross(ray.dir).length();
        expect(miss).toBeLessThanOrEqual(TOL * (1 + toTarget.length()));
      }),
      { numRuns: 200 },
    );
  });

  it("points at the focus plane converge across lens samples (thin lens)", () => {
    const from = new Vec3(0, 0, 6);
    const at = new Vec3(0, 0, 0);
    const cam = new Camera({ from, at, up: UP, vfovDeg: 35, aspect: 1.25, aperture: 0.8 });
    const view = at.sub(from).normalize();
    const focus = at.sub(from).length();
    fc.assert(
      fc.property(unitArb, unitArb, seedArb, (s, t, seed) => {
        // The focal point of image point (s, t) is where the ray crosses the focus plane.
        const focalPoint = (ray: { origin: Vec3; dir: Vec3 }): Vec3 => {
          const dt = (focus - ray.origin.sub(from).dot(view)) / ray.dir.dot(view);
          return ray.origin.add(ray.dir.scale(dt));
        };
        const a = focalPoint(cam.ray(s, t, Rng.forPixel(seed, 0, 0, 0)));
        const b = focalPoint(cam.ray(s, t, Rng.forPixel(seed + 1, 0, 0, 0)));
        expect(a.nearlyEquals(b, 1e-7)).toBe(true);
      }),
      { numRuns: 200 },
    );
  });

  it("rejects degenerate or out-of-range parameters", () => {
    const base = { from: new Vec3(0, 0, 5), at: ORIGIN, up: UP, vfovDeg: 40, aspect: 1, aperture: 0 };
    expect(() => new Camera({ ...base, at: base.from })).toThrow(RangeError);
    expect(() => new Camera({ ...base, up: new Vec3(0, 0, 2) })).toThrow(RangeError);
    expect(() => new Camera({ ...base, vfovDeg: 0 })).toThrow(RangeError);
    expect(() => new Camera({ ...base, vfovDeg: 180 })).toThrow(RangeError);
    expect(() => new Camera({ ...base, vfovDeg: Number.NaN })).toThrow(RangeError);
    expect(() => new Camera({ ...base, aspect: 0 })).toThrow(RangeError);
    expect(() => new Camera({ ...base, aspect: Infinity })).toThrow(RangeError);
    expect(() => new Camera({ ...base, aperture: -0.1 })).toThrow(RangeError);
    expect(() => new Camera({ ...base, aperture: Number.NaN })).toThrow(RangeError);
    expect(() => new Camera({ ...base, focusDist: 0 })).toThrow(RangeError);
    expect(() => new Camera({ ...base, focusDist: -1 })).toThrow(RangeError);
    expect(() => new Camera({ ...base, from: new Vec3(Number.NaN, 0, 5) })).toThrow(RangeError);
  });
});
