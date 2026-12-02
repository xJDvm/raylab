import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { EPS, Vec3 } from "../src/index.js";

const X = new Vec3(1, 0, 0);
const Y = new Vec3(0, 1, 0);
const Z = new Vec3(0, 0, 1);

const finite = fc.double({ min: -1e6, max: 1e6, noNaN: true, noDefaultInfinity: true });
const vec = fc.tuple(finite, finite, finite).map(([x, y, z]) => new Vec3(x, y, z));
const unitVec = vec
  .filter((v) => v.length() >= 0.1)
  .map((v) => v.normalize());

describe("Vec3 known cases", () => {
  it("cross product follows the right-hand rule on the axes", () => {
    expect(X.cross(Y).nearlyEquals(Z)).toBe(true);
    expect(Y.cross(Z).nearlyEquals(X)).toBe(true);
    expect(Z.cross(X).nearlyEquals(Y)).toBe(true);
    expect(Y.cross(X).nearlyEquals(Z.neg())).toBe(true);
  });

  it("add, sub, mul, scale and neg are component-wise", () => {
    const a = new Vec3(1, 2, 3);
    const b = new Vec3(4, -5, 6);
    expect(a.add(b)).toEqual(new Vec3(5, -3, 9));
    expect(a.sub(b)).toEqual(new Vec3(-3, 7, -3));
    expect(a.mul(b)).toEqual(new Vec3(4, -10, 18));
    expect(a.scale(-2)).toEqual(new Vec3(-2, -4, -6));
    expect(a.neg()).toEqual(new Vec3(-1, -2, -3));
  });

  it("length and dot agree with the 3-4-5 triangle", () => {
    const v = new Vec3(3, 4, 0);
    expect(v.lengthSquared()).toBe(25);
    expect(v.length()).toBe(5);
    expect(v.dot(new Vec3(4, -3, 0))).toBe(0);
  });

  it("normalize returns a unit vector in the same direction", () => {
    const n = new Vec3(0, 3, -4).normalize();
    expect(n.length()).toBeCloseTo(1, 15);
    expect(n.nearlyEquals(new Vec3(0, 0.6, -0.8), 1e-15)).toBe(true);
  });

  it("normalize rejects the zero vector and non-finite vectors", () => {
    expect(() => new Vec3(0, 0, 0).normalize()).toThrow(RangeError);
    expect(() => new Vec3(Infinity, 0, 0).normalize()).toThrow(RangeError);
    expect(() => new Vec3(NaN, 0, 0).normalize()).toThrow(RangeError);
  });

  it("reflect about the normal mirrors the tangential component", () => {
    const incoming = new Vec3(1, -1, 0).normalize();
    const reflected = incoming.reflect(Y);
    expect(reflected.nearlyEquals(new Vec3(1, 1, 0).normalize())).toBe(true);
  });

  it("reflect of a perpendicular ray reverses it", () => {
    expect(Y.neg().reflect(Y).nearlyEquals(Y)).toBe(true);
  });

  it("refract with eta = 1 keeps the direction", () => {
    const incoming = new Vec3(0.6, -0.8, 0);
    const out = incoming.refract(Y, 1);
    expect(out).not.toBeNull();
    expect(out!.nearlyEquals(incoming, 1e-12)).toBe(true);
  });

  it("refract with eta = 1 keeps a near-normal incident direction", () => {
    // cos(theta) ~ 1e-9: the naive 1 - eta^2 (1 - cos^2) form lost cos^2 here.
    const incoming = new Vec3(1, 0, 0);
    const normal = new Vec3(-1.0000000000000003e-9, 0, -1);
    const out = incoming.refract(normal, 1);
    expect(out).not.toBeNull();
    expect(out!.nearlyEquals(incoming, 1e-12)).toBe(true);
  });

  it("refract bends towards the normal when entering a denser medium", () => {
    // Snell: sin(theta_t) = eta * sin(theta_i) with eta = 1 / 1.5.
    const incoming = new Vec3(0.6, -0.8, 0);
    const out = incoming.refract(Y, 1 / 1.5);
    expect(out).not.toBeNull();
    expect(out!.x).toBeCloseTo(0.4, 12);
    expect(out!.y).toBeCloseTo(-Math.sqrt(0.84), 12);
    expect(out!.length()).toBeCloseTo(1, 12);
  });

  it("refract returns null on total internal reflection", () => {
    // Leaving glass (ior 1.5) at sin(theta) = 0.8 > 1 / 1.5: no transmitted ray.
    const grazing = new Vec3(0.8, -0.6, 0);
    expect(grazing.refract(Y, 1.5)).toBeNull();
  });

  it("refract is defined for a shallow angle just below the critical angle", () => {
    // sin(theta) = 0.6 < 1 / 1.5, so transmission still exists.
    const shallow = new Vec3(0.6, -0.8, 0);
    expect(shallow.refract(Y, 1.5)).not.toBeNull();
  });

  it("exposes a small positive self-intersection offset", () => {
    expect(EPS).toBe(1e-4);
  });
});

describe("Vec3 properties", () => {
  it("normalize gives length 1 within 1e-12 for non-zero vectors", () => {
    fc.assert(
      fc.property(vec.filter((v) => v.length() >= 1e-6), (v) => {
        expect(Math.abs(v.normalize().length() - 1)).toBeLessThanOrEqual(1e-12);
      }),
      { numRuns: 200 },
    );
  });

  it("cross product is orthogonal to both operands", () => {
    fc.assert(
      fc.property(vec, vec, (a, b) => {
        const c = a.cross(b);
        const scale = Math.max(1, a.length() * b.length());
        expect(Math.abs(c.dot(a))).toBeLessThanOrEqual(1e-9 * scale * scale);
        expect(Math.abs(c.dot(b))).toBeLessThanOrEqual(1e-9 * scale * scale);
      }),
      { numRuns: 200 },
    );
  });

  it("reflect preserves length and is an involution", () => {
    fc.assert(
      fc.property(unitVec, unitVec, (v, n) => {
        const r = v.reflect(n);
        expect(Math.abs(r.length() - 1)).toBeLessThanOrEqual(1e-9);
        expect(r.reflect(n).nearlyEquals(v, 1e-9)).toBe(true);
      }),
    );
  });

  it("refract with eta = 1 returns the incident direction", () => {
    fc.assert(
      fc.property(unitVec, unitVec, (v, m) => {
        // Normal facing against the incident ray.
        const n = v.dot(m) > 0 ? m.neg() : m;
        const out = v.refract(n, 1);
        expect(out).not.toBeNull();
        expect(out!.nearlyEquals(v, 1e-9)).toBe(true);
      }),
      { numRuns: 200 },
    );
  });

  it("refract output is unit length, or null exactly when total reflection occurs", () => {
    const eta = fc.double({ min: 0.5, max: 2, noNaN: true, noDefaultInfinity: true });
    fc.assert(
      fc.property(unitVec, unitVec, eta, (v, m, etaRatio) => {
        const n = v.dot(m) > 0 ? m.neg() : m;
        const cosI = -v.dot(n);
        const tir = etaRatio * etaRatio * (1 - cosI * cosI) > 1;
        const out = v.refract(n, etaRatio);
        if (tir) {
          // Allow a tiny window around the critical angle where rounding decides.
          if (out !== null) {
            expect(Math.abs(etaRatio * etaRatio * (1 - cosI * cosI) - 1)).toBeLessThan(1e-9);
          }
        } else {
          expect(out).not.toBeNull();
          expect(Math.abs(out!.length() - 1)).toBeLessThanOrEqual(1e-9);
        }
      }),
      { numRuns: 200 },
    );
  });
});
