import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  Camera,
  Plane,
  Ray,
  Rng,
  Sphere,
  Vec3,
  buildScene,
  emissive,
  glass,
  lambertian,
  metal,
  radiance,
  type IntegratorStats,
  type Material,
  type Scene,
  type SceneDescription,
} from "../src/index.js";

const UP = new Vec3(0, 1, 0);
/** Camera up vector; not parallel to any view axis used in these tests. */
const CAMERA_UP = new Vec3(0, 0, 1);

/** Camera looking from `from` at the origin, with a 40° vertical field of view. */
function cameraFrom(from: Vec3): Camera {
  return new Camera({
    from,
    at: new Vec3(0, 0, 0),
    up: CAMERA_UP,
    vfovDeg: 40,
    aspect: 1,
    aperture: 0,
  });
}

/** Scene built from `description`, with defaults for the fields a test does not use. */
function sceneOf(
  description: Partial<SceneDescription> & Pick<SceneDescription, "materials">,
): Scene {
  return buildScene({
    primitives: [],
    planes: [],
    background: new Vec3(0, 0, 0),
    camera: cameraFrom(new Vec3(0, 1, 5)),
    ...description,
  });
}

/** Fresh statistics object. */
function freshStats(): IntegratorStats {
  return { invalidSamples: 0 };
}

/** Luminance with the same weights the integrator uses. */
function luminance(c: Vec3): number {
  return 0.2126 * c.x + 0.7152 * c.y + 0.0722 * c.z;
}

/** Mean of `n` radiance samples taken through random pixels of `scene`. */
function meanRadiance(scene: Scene, n: number, seed: number, maxDepth: number): Vec3 {
  const rng = Rng.forPixel(seed, 0, 0, 0);
  let sum = new Vec3(0, 0, 0);
  for (let i = 0; i < n; i++) {
    const ray = scene.camera.ray(rng.next(), rng.next(), rng);
    sum = sum.add(radiance(scene, ray, rng, { maxDepth }, freshStats()));
  }
  return sum.scale(1 / n);
}

/** Mean of `n` radiance samples along the fixed `ray`, red channel. */
function meanSamples(scene: Scene, ray: Ray, n: number, seed: number): number {
  const rng = Rng.forPixel(seed, 0, 0, 0);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    sum += radiance(scene, ray, rng, { maxDepth: 1 }, freshStats()).x;
  }
  return sum / n;
}

describe("radiance", () => {
  it("returns the background colour for rays that leave an empty scene", () => {
    const background = new Vec3(0.2, 0.4, 0.6);
    const scene = sceneOf({ materials: [], background });
    const stats = freshStats();
    const rng = Rng.forPixel(7, 0, 0, 0);
    const ray = new Ray(new Vec3(0, 0, 0), new Vec3(0, 1, 0));
    expect(radiance(scene, ray, rng, { maxDepth: 5 }, stats)).toEqual(background);
    expect(stats.invalidSamples).toBe(0);
  });

  it("returns the emitted radiance of a light seen directly by the camera", () => {
    const glow = new Vec3(0.5, 0.25, 0.125);
    const scene = sceneOf({
      materials: [emissive(glow)],
      primitives: [new Sphere(new Vec3(0, 0, 0), 1, 0)],
    });
    const ray = new Ray(new Vec3(0, 0, 5), new Vec3(0, 0, -1));
    const out = radiance(scene, ray, Rng.forPixel(1, 0, 0, 0), { maxDepth: 4 }, freshStats());
    expect(out.nearlyEquals(glow, 1e-12)).toBe(true);
  });

  it("returns black for a ray that escapes a scene with a black background", () => {
    const scene = sceneOf({
      materials: [lambertian(new Vec3(1, 1, 1))],
      planes: [new Plane(new Vec3(0, -1, 0), UP, 0)],
    });
    const ray = new Ray(new Vec3(0, 0, 0), new Vec3(0, 1, 0));
    const out = radiance(scene, ray, Rng.forPixel(2, 0, 0, 0), { maxDepth: 4 }, freshStats());
    expect(out).toEqual(new Vec3(0, 0, 0));
  });

  it("converges to 1 for a white plane under a sky of radiance 1 (white furnace)", () => {
    const scene = sceneOf({
      materials: [lambertian(new Vec3(1, 1, 1))],
      planes: [new Plane(new Vec3(0, 0, 0), UP, 0)],
      background: new Vec3(1, 1, 1),
      camera: cameraFrom(new Vec3(0, 1, 0)),
    });
    const mean = meanRadiance(scene, 2000, 11, 8);
    for (const c of [mean.x, mean.y, mean.z]) {
      expect(Math.abs(c - 1)).toBeLessThanOrEqual(0.05);
    }
  });

  it("estimates direct light from an emissive sphere by next-event estimation", () => {
    // The camera sits inside a sphere of radiance 1 and looks down at a white plane.
    // Every direction above the plane sees radiance 1, so the plane converges to 1.
    // Only next-event estimation can supply that value at maxDepth 1.
    const scene = sceneOf({
      materials: [lambertian(new Vec3(1, 1, 1)), emissive(new Vec3(1, 1, 1))],
      primitives: [new Sphere(new Vec3(0, 0, 0), 10, 1)],
      planes: [new Plane(new Vec3(0, 0, 0), UP, 0)],
      camera: cameraFrom(new Vec3(0, 2, 0)),
    });
    const ray = new Ray(new Vec3(0, 2, 0), new Vec3(0, -1, 0));
    expect(Math.abs(meanSamples(scene, ray, 20000, 3) - 1)).toBeLessThanOrEqual(0.05);
  });

  it("darkens a surface that a blocker shades from the light", () => {
    // Vertical ray down to the origin, with the light sphere around it and an
    // absorbing blocker that shadows part of the upper hemisphere at the origin.
    const materials = [
      lambertian(new Vec3(1, 1, 1)),
      lambertian(new Vec3(0, 0, 0)),
      emissive(new Vec3(1, 1, 1)),
    ];
    const ray = new Ray(new Vec3(0, 1, 0), new Vec3(0, -1, 0));
    const plane = new Plane(new Vec3(0, 0, 0), UP, 0);
    const light = new Sphere(new Vec3(0, 0, 0), 10, 2);
    const open = sceneOf({ materials, primitives: [light], planes: [plane] });
    const blocked = sceneOf({
      materials,
      primitives: [light, new Sphere(new Vec3(0.5, 0.5, 0), 0.3, 1)],
      planes: [plane],
    });
    const openMean = meanSamples(open, ray, 20000, 5);
    const blockedMean = meanSamples(blocked, ray, 20000, 5);
    expect(openMean).toBeGreaterThan(0.97);
    expect(blockedMean).toBeLessThan(openMean - 0.05);
    expect(blockedMean).toBeGreaterThan(0.5);
  });

  it("counts a light only once: a diffuse bounce that reaches a light adds nothing", () => {
    // At maxDepth 2 the first bounce from the plane reaches the emitting sphere.
    // Next-event estimation already accounts for that light, so the total stays
    // at 1; counting the bounce as well would give about 2.
    const scene = sceneOf({
      materials: [lambertian(new Vec3(1, 1, 1)), emissive(new Vec3(1, 1, 1))],
      primitives: [new Sphere(new Vec3(0, 0, 0), 10, 1)],
      planes: [new Plane(new Vec3(0, 0, 0), UP, 0)],
      camera: cameraFrom(new Vec3(0, 2, 0)),
    });
    const mean = meanRadiance(scene, 20000, 9, 2).x;
    expect(Math.abs(mean - 1)).toBeLessThanOrEqual(0.05);
  });

  it("clamps bright samples to maxSampleLuminance while keeping their hue", () => {
    const scene = sceneOf({
      materials: [emissive(new Vec3(100, 50, 0))],
      primitives: [new Sphere(new Vec3(0, 0, 0), 1, 0)],
    });
    const ray = new Ray(new Vec3(0, 0, 5), new Vec3(0, 0, -1));
    const rng = Rng.forPixel(4, 0, 0, 0);
    const clamped = radiance(scene, ray, rng, { maxDepth: 2 }, freshStats());
    expect(luminance(clamped)).toBeCloseTo(20, 9);
    expect(clamped.x / clamped.y).toBeCloseTo(2, 9);

    const loose = radiance(
      scene,
      ray,
      rng,
      { maxDepth: 2, maxSampleLuminance: 1000 },
      freshStats(),
    );
    expect(loose).toEqual(new Vec3(100, 50, 0));
  });

  it("drops rays with a zero direction or a non-finite origin and counts them", () => {
    const scene = sceneOf({ materials: [], background: new Vec3(1, 1, 1) });
    const rng = Rng.forPixel(6, 0, 0, 0);
    const stats = freshStats();
    const zeroDir = new Ray(new Vec3(0, 0, 0), new Vec3(0, 0, 0));
    const badOrigin = new Ray(new Vec3(NaN, 0, 0), new Vec3(0, 0, 1));
    const infDir = new Ray(new Vec3(0, 0, 0), new Vec3(0, Infinity, 0));
    expect(radiance(scene, zeroDir, rng, { maxDepth: 3 }, stats)).toEqual(new Vec3(0, 0, 0));
    expect(radiance(scene, badOrigin, rng, { maxDepth: 3 }, stats)).toEqual(new Vec3(0, 0, 0));
    expect(radiance(scene, infDir, rng, { maxDepth: 3 }, stats)).toEqual(new Vec3(0, 0, 0));
    expect(stats.invalidSamples).toBe(3);
  });

  it("rejects a maxDepth outside [1, 256] or a non-integer", () => {
    const scene = sceneOf({ materials: [] });
    const ray = new Ray(new Vec3(0, 0, 0), new Vec3(0, 0, 1));
    const rng = Rng.forPixel(0, 0, 0, 0);
    for (const maxDepth of [0, -1, 1.5, 257, NaN, Infinity]) {
      expect(() => radiance(scene, ray, rng, { maxDepth }, freshStats())).toThrow(RangeError);
    }
    expect(() =>
      radiance(scene, ray, rng, { maxDepth: 256 }, freshStats()),
    ).not.toThrow();
  });

  it("rejects a maxSampleLuminance that is not positive and finite", () => {
    const scene = sceneOf({ materials: [] });
    const ray = new Ray(new Vec3(0, 0, 0), new Vec3(0, 0, 1));
    const rng = Rng.forPixel(0, 0, 0, 0);
    for (const maxSampleLuminance of [0, -1, NaN, Infinity]) {
      expect(() =>
        radiance(scene, ray, rng, { maxDepth: 2, maxSampleLuminance }, freshStats()),
      ).toThrow(RangeError);
    }
  });

  it("keeps every sample finite and non-negative in random scenes (I1)", () => {
    const unit = fc.double({ min: 0, max: 1, noNaN: true });
    const radianceComponent = fc.double({ min: 0, max: 50, noNaN: true });
    const materialsArb = fc.tuple(
      fc.tuple(unit, unit, unit),
      unit,
      fc.double({ min: 1, max: 3, noNaN: true }),
      fc.tuple(radianceComponent, radianceComponent, radianceComponent),
    ).map(([[ar, ag, ab], fuzz, ior, [er, eg, eb]]): Material[] => [
      lambertian(new Vec3(ar, ag, ab)),
      metal(new Vec3(ar, ab, ag), fuzz),
      glass(ior),
      emissive(new Vec3(er, eg, eb)),
    ]);
    const coord = fc.double({ min: -2, max: 2, noNaN: true });
    const sphereArb = fc.tuple(
      coord,
      coord,
      coord,
      fc.double({ min: 0.2, max: 1, noNaN: true }),
      fc.integer({ min: 0, max: 3 }),
    );

    fc.assert(
      fc.property(
        materialsArb,
        fc.array(sphereArb, { minLength: 0, maxLength: 5 }),
        fc.integer({ min: 1, max: 12 }),
        fc.integer({ min: 0, max: 0xffffffff }),
        (materials, spheres, maxDepth, seed) => {
          const scene = sceneOf({
            materials,
            primitives: spheres.map(([x, y, z, r, m]) => new Sphere(new Vec3(x, y, z), r, m)),
            planes: [new Plane(new Vec3(0, -1.5, 0), UP, 0)],
            background: new Vec3(0.5, 0.5, 0.5),
            camera: cameraFrom(new Vec3(0, 1, 6)),
          });
          const rng = Rng.forPixel(seed, 0, 0, 0);
          const stats = freshStats();
          for (let i = 0; i < 4; i++) {
            const ray = scene.camera.ray(rng.next(), rng.next(), rng);
            const c = radiance(scene, ray, rng, { maxDepth }, stats);
            for (const v of [c.x, c.y, c.z]) {
              expect(Number.isFinite(v)).toBe(true);
              expect(v).toBeGreaterThanOrEqual(0);
            }
            expect(luminance(c)).toBeLessThanOrEqual(20 + 1e-9);
          }
          expect(stats.invalidSamples).toBe(0);
        },
      ),
      { numRuns: 150 },
    );
  });
});
