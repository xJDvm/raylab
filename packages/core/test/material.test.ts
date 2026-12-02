import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  EPS,
  Plane,
  Ray,
  Rng,
  Vec3,
  emissive,
  glass,
  lambertian,
  metal,
  scatter,
  type Hit,
  type Material,
} from "../src/index.js";

const ORIGIN = new Vec3(0, 0, 0);
const UP = new Vec3(0, 1, 0);
const TOL = 1e-9;

const unit = fc.double({ min: 0, max: 1, noNaN: true });
const coord = fc.double({ min: -1, max: 1, noNaN: true });
const scaleArb = fc.double({ min: 0.1, max: 10, noNaN: true });
const seedArb = fc.integer({ min: 0, max: 0xffffffff });
const iorArb = fc.double({ min: 1, max: 3, noNaN: true });
const fuzzArb = fc.double({ min: 0, max: 1, noNaN: true });

const colourArb = fc.tuple(unit, unit, unit).map(([r, g, b]) => new Vec3(r, g, b));
const unitVecArb = fc
  .tuple(coord, coord, coord)
  .filter(([x, y, z]) => x * x + y * y + z * z > 0.01)
  .map(([x, y, z]) => new Vec3(x, y, z).normalize());

/** Random plane normal, incident direction and ray scale, rejecting grazing pairs that miss the plane. */
const sceneArb = fc
  .tuple(unitVecArb, unitVecArb, scaleArb)
  .filter(([n, d]) => Math.abs(d.dot(n)) > 1e-3)
  .map(([n, d, k]) => setUp(n, d, k));

/** Scene for one scatter test: a ray and the hit it produces on a plane. */
interface Setup {
  readonly rayIn: Ray;
  readonly hit: Hit;
}

/**
 * Builds a ray `k·d` that starts at `-d` and strikes the plane `n · x = 0`
 * at the origin. The hit side (front or back) follows from the sign of `d · n`.
 * The caller must ensure `d · n` is not close to zero.
 */
function setUp(n: Vec3, d: Vec3, k: number): Setup {
  const rayIn = new Ray(d.neg(), d.scale(k));
  const hit = new Plane(ORIGIN, n, 0).intersect(rayIn);
  if (hit === null) {
    throw new Error("test setup: ray must strike the plane");
  }
  return { rayIn, hit };
}

/** Asserts every component of `v` lies in `[0, 1]`. */
function expectUnitColour(v: Vec3): void {
  for (const c of [v.x, v.y, v.z]) {
    expect(c).toBeGreaterThanOrEqual(0);
    expect(c).toBeLessThanOrEqual(1);
  }
}

/** Fraction of `n` independent scatter events for which `keep` holds. */
function frequency(
  material: Material,
  setup: Setup,
  n: number,
  keep: (outDir: Vec3) => boolean,
): number {
  const rng = Rng.forPixel(12345, 0, 0, 0);
  let hits = 0;
  for (let i = 0; i < n; i++) {
    const out = scatter(material, setup.rayIn, setup.hit, rng);
    if (out !== null && keep(out.ray.dir)) {
      hits++;
    }
  }
  return hits / n;
}

describe("material constructors", () => {
  it("accept valid parameters", () => {
    expect(lambertian(new Vec3(0, 0.5, 1))).toEqual({ kind: "lambert", albedo: new Vec3(0, 0.5, 1) });
    expect(metal(new Vec3(1, 1, 1), 0.3)).toEqual({ kind: "metal", albedo: new Vec3(1, 1, 1), fuzz: 0.3 });
    expect(glass(1.5)).toEqual({ kind: "glass", ior: 1.5 });
    expect(emissive(new Vec3(4, 4, 4))).toEqual({ kind: "emissive", radiance: new Vec3(4, 4, 4) });
  });

  it("reject albedo components outside [0, 1] or not finite", () => {
    expect(() => lambertian(new Vec3(-1e-6, 0, 0))).toThrow(RangeError);
    expect(() => lambertian(new Vec3(0, 1 + 1e-6, 0))).toThrow(RangeError);
    expect(() => lambertian(new Vec3(0, 0, Number.NaN))).toThrow(RangeError);
    expect(() => metal(new Vec3(2, 0, 0), 0)).toThrow(RangeError);
  });

  it("reject fuzz outside [0, 1]", () => {
    expect(() => metal(new Vec3(1, 1, 1), -0.01)).toThrow(RangeError);
    expect(() => metal(new Vec3(1, 1, 1), 1.01)).toThrow(RangeError);
    expect(() => metal(new Vec3(1, 1, 1), Number.NaN)).toThrow(RangeError);
  });

  it("reject ior outside [1, 3]", () => {
    expect(() => glass(0.99)).toThrow(RangeError);
    expect(() => glass(3.01)).toThrow(RangeError);
    expect(() => glass(Number.NaN)).toThrow(RangeError);
    expect(() => glass(Infinity)).toThrow(RangeError);
    expect(glass(1)).toEqual({ kind: "glass", ior: 1 });
    expect(glass(3)).toEqual({ kind: "glass", ior: 3 });
  });

  it("reject negative or non-finite radiance", () => {
    expect(() => emissive(new Vec3(-0.5, 0, 0))).toThrow(RangeError);
    expect(() => emissive(new Vec3(0, Infinity, 0))).toThrow(RangeError);
  });
});

describe("scatter invariants", () => {
  it("M1: lambertian and metal attenuation stays in [0, 1] for albedo in [0, 1]", () => {
    fc.assert(
      fc.property(colourArb, fuzzArb, sceneArb, seedArb, (albedo, fuzz, setup, seed) => {
        const rng = Rng.forPixel(seed, 1, 1, 1);
        for (const mat of [lambertian(albedo), metal(albedo, fuzz)]) {
          const out = scatter(mat, setup.rayIn, setup.hit, rng);
          if (out !== null) {
            expectUnitColour(out.attenuation);
          }
        }
      }),
      { numRuns: 200 },
    );
  });

  it("M1: glass attenuation is exactly white", () => {
    fc.assert(
      fc.property(iorArb, sceneArb, seedArb, (ior, setup, seed) => {
        const out = scatter(glass(ior), setup.rayIn, setup.hit, Rng.forPixel(seed, 2, 2, 2));
        expect(out).not.toBeNull();
        expect(out!.attenuation.nearlyEquals(new Vec3(1, 1, 1), 0)).toBe(true);
      }),
      { numRuns: 200 },
    );
  });

  it("M2: lambertian directions are unit length and above the surface", () => {
    fc.assert(
      fc.property(colourArb, sceneArb, seedArb, (albedo, setup, seed) => {
        const rng = Rng.forPixel(seed, 3, 3, 3);
        for (let i = 0; i < 8; i++) {
          const out = scatter(lambertian(albedo), setup.rayIn, setup.hit, rng);
          expect(out).not.toBeNull();
          const dir = out!.ray.dir;
          expect(Math.abs(dir.length() - 1)).toBeLessThanOrEqual(TOL);
          expect(dir.dot(setup.hit.normal)).toBeGreaterThanOrEqual(-TOL);
        }
      }),
      { numRuns: 200 },
    );
  });

  it("M2: metal directions are unit length and above the surface when they leave", () => {
    fc.assert(
      fc.property(colourArb, fuzzArb, sceneArb, seedArb, (albedo, fuzz, setup, seed) => {
        const rng = Rng.forPixel(seed, 4, 4, 4);
        for (let i = 0; i < 8; i++) {
          const out = scatter(metal(albedo, fuzz), setup.rayIn, setup.hit, rng);
          if (out !== null) {
            const dir = out.ray.dir;
            expect(Math.abs(dir.length() - 1)).toBeLessThanOrEqual(TOL);
            expect(dir.dot(setup.hit.normal)).toBeGreaterThan(0);
          }
        }
      }),
      { numRuns: 200 },
    );
  });

  it("M2: glass directions are unit length and either mirror-reflected or transmitted", () => {
    fc.assert(
      fc.property(iorArb, sceneArb, seedArb, (ior, setup, seed) => {
        const incident = setup.rayIn.dir.normalize();
        const rng = Rng.forPixel(seed, 5, 5, 5);
        for (let i = 0; i < 8; i++) {
          const dir = scatter(glass(ior), setup.rayIn, setup.hit, rng)!.ray.dir;
          expect(Math.abs(dir.length() - 1)).toBeLessThanOrEqual(TOL);
          const normal = setup.hit.normal;
          if (dir.dot(normal) > 0) {
            expect(dir.nearlyEquals(incident.reflect(normal), TOL)).toBe(true);
          } else {
            expect(dir.dot(normal)).toBeLessThan(0);
          }
        }
      }),
      { numRuns: 200 },
    );
  });

  it("continuation rays start EPS off the surface, on the side they leave", () => {
    fc.assert(
      fc.property(iorArb, sceneArb, seedArb, (ior, setup, seed) => {
        const rng = Rng.forPixel(seed, 6, 6, 6);
        for (const mat of [lambertian(new Vec3(1, 1, 1)), glass(ior)]) {
          const out = scatter(mat, setup.rayIn, setup.hit, rng);
          expect(out).not.toBeNull();
          const offset = out!.ray.origin.sub(setup.hit.point);
          expect(Math.abs(offset.length() - EPS)).toBeLessThanOrEqual(TOL);
          expect(Math.sign(offset.dot(setup.hit.normal))).toBe(
            Math.sign(out!.ray.dir.dot(setup.hit.normal)),
          );
        }
      }),
      { numRuns: 200 },
    );
  });

  it("metal with fuzz 0 is a perfect mirror", () => {
    fc.assert(
      fc.property(colourArb, sceneArb, seedArb, (albedo, setup, seed) => {
        const out = scatter(metal(albedo, 0), setup.rayIn, setup.hit, Rng.forPixel(seed, 7, 7, 7));
        expect(out).not.toBeNull();
        const mirror = setup.rayIn.dir.normalize().reflect(setup.hit.normal);
        expect(out!.ray.dir.nearlyEquals(mirror, TOL)).toBe(true);
      }),
      { numRuns: 200 },
    );
  });

  it("emissive surfaces never scatter", () => {
    fc.assert(
      fc.property(colourArb, sceneArb, seedArb, (radiance, setup, seed) => {
        expect(scatter(emissive(radiance), setup.rayIn, setup.hit, Rng.forPixel(seed, 8, 8, 8))).toBeNull();
      }),
      { numRuns: 200 },
    );
  });
});

describe("lambertian distribution", () => {
  it("is cosine-weighted: mean cos θ is 2/3", () => {
    const setup = setUp(UP, new Vec3(0.3, -1, 0.2), 1);
    const rng = Rng.forPixel(99, 0, 0, 0);
    const mat = lambertian(new Vec3(1, 1, 1));
    const n = 20000;
    let sum = 0;
    for (let i = 0; i < n; i++) {
      sum += scatter(mat, setup.rayIn, setup.hit, rng)!.ray.dir.dot(setup.hit.normal);
    }
    expect(sum / n).toBeCloseTo(2 / 3, 1);
  });
});

describe("glass (Schlick and Snell)", () => {
  const down = new Vec3(0, -1, 0);

  it("reflects about 4% at normal incidence for ior 1.5", () => {
    const setup = setUp(UP, down, 1);
    const reflectFraction = frequency(glass(1.5), setup, 20000, (dir) => dir.dot(setup.hit.normal) > 0);
    expect(reflectFraction).toBeGreaterThan(0.03);
    expect(reflectFraction).toBeLessThan(0.05);
  });

  it("reflects with high probability at grazing incidence (Schlick ≈ 1)", () => {
    // Incidence about 89.9°: the cosine is 0.001, so the Schlick term is ≈ 0.995.
    const setup = setUp(UP, new Vec3(1, -0.001, 0), 1);
    const reflectFraction = frequency(glass(1.5), setup, 2000, (dir) => dir.dot(setup.hit.normal) > 0);
    expect(reflectFraction).toBeGreaterThan(0.98);
  });

  it("always reflects under total internal reflection", () => {
    // Leaving glass (ior 1.5) at 60° from the normal: sin θt = 1.5 · 0.866 > 1.
    const setup = setUp(UP, new Vec3(Math.sin(Math.PI / 3), Math.cos(Math.PI / 3), 0), 1);
    expect(setup.hit.frontFace).toBe(false);
    const reflectFraction = frequency(glass(1.5), setup, 500, (dir) => dir.dot(setup.hit.normal) > 0);
    expect(reflectFraction).toBe(1);
  });

  it("transmits straight through at normal incidence", () => {
    const setup = setUp(UP, down, 1);
    const rng = Rng.forPixel(5, 0, 0, 0);
    let transmitted = 0;
    for (let i = 0; i < 500; i++) {
      const dir = scatter(glass(1.5), setup.rayIn, setup.hit, rng)!.ray.dir;
      if (dir.dot(setup.hit.normal) < 0) {
        transmitted++;
        expect(dir.nearlyEquals(down, TOL)).toBe(true);
      }
    }
    expect(transmitted).toBeGreaterThan(0);
  });

  it("bends transmitted rays according to Snell's law", () => {
    // 30° incidence entering ior 1.5: the tangential part of the refracted direction has length sin30 / 1.5.
    const incidence = Math.PI / 6;
    const setup = setUp(UP, new Vec3(Math.sin(incidence), -Math.cos(incidence), 0), 1);
    const rng = Rng.forPixel(6, 0, 0, 0);
    let transmitted = 0;
    for (let i = 0; i < 500; i++) {
      const dir = scatter(glass(1.5), setup.rayIn, setup.hit, rng)!.ray.dir;
      if (dir.dot(setup.hit.normal) < 0) {
        transmitted++;
        const tangential = dir.sub(setup.hit.normal.scale(dir.dot(setup.hit.normal)));
        expect(tangential.length()).toBeCloseTo(Math.sin(incidence) / 1.5, 9);
      }
    }
    expect(transmitted).toBeGreaterThan(0);
  });
});

describe("metal fuzz", () => {
  it("fuzz 1 at grazing incidence absorbs some samples and keeps others", () => {
    const setup = setUp(UP, new Vec3(1, -0.05, 0), 1);
    const rng = Rng.forPixel(8, 0, 0, 0);
    const mat = metal(new Vec3(1, 1, 1), 1);
    let absorbed = 0;
    let kept = 0;
    for (let i = 0; i < 1000; i++) {
      if (scatter(mat, setup.rayIn, setup.hit, rng) === null) {
        absorbed++;
      } else {
        kept++;
      }
    }
    expect(absorbed).toBeGreaterThan(0);
    expect(kept).toBeGreaterThan(0);
  });
});
