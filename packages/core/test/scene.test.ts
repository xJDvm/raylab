import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  Camera,
  Plane,
  Ray,
  Rng,
  Sphere,
  Triangle,
  Vec3,
  buildScene,
  bvhStats,
  emissive,
  intersectBvh,
  lambertian,
  metal,
  sampleLight,
  type Light,
  type Material,
  type SceneDescription,
} from "../src/index.js";

const camera = new Camera({
  from: new Vec3(0, 1, 5),
  at: new Vec3(0, 0, 0),
  up: new Vec3(0, 1, 0),
  vfovDeg: 40,
  aspect: 1,
  aperture: 0,
});

const materials: readonly Material[] = [
  lambertian(new Vec3(0.5, 0.5, 0.5)),
  metal(new Vec3(0.9, 0.8, 0.7), 0.1),
  emissive(new Vec3(4, 4, 4)),
];

/** Description with no primitives and a black background, overridable per test. */
function description(overrides: Partial<SceneDescription> = {}): SceneDescription {
  return {
    primitives: [],
    planes: [],
    materials,
    background: new Vec3(0.1, 0.2, 0.3),
    camera,
    ...overrides,
  };
}

const coord = fc.double({ min: -2, max: 2, noNaN: true });
const vecArb = fc.tuple(coord, coord, coord).map(([x, y, z]) => new Vec3(x, y, z));

/** Non-degenerate triangle with vertices in `[-2, 2]³`. */
const triangleArb = fc
  .tuple(vecArb, vecArb, vecArb)
  .filter(([a, b, c]) => b.sub(a).cross(c.sub(a)).length() > 0.05)
  .map(([a, b, c]) => new Triangle(a, b, c, 2));

/** Barycentric coordinates `(u, v)` of `p` with respect to the triangle's edges. */
function barycentric(tri: Triangle, p: Vec3): [number, number] {
  const e1 = tri.b.sub(tri.a);
  const e2 = tri.c.sub(tri.a);
  const r = p.sub(tri.a);
  const d11 = e1.dot(e1);
  const d12 = e1.dot(e2);
  const d22 = e2.dot(e2);
  const d1r = e1.dot(r);
  const d2r = e2.dot(r);
  const det = d11 * d22 - d12 * d12;
  return [(d22 * d1r - d12 * d2r) / det, (d11 * d2r - d12 * d1r) / det];
}

describe("buildScene", () => {
  it("builds an empty scene with no lights and no BVH nodes", () => {
    const scene = buildScene(description());
    expect(scene.lights).toHaveLength(0);
    expect(bvhStats(scene.bvh).nodes).toBe(0);
    expect(intersectBvh(scene.bvh, new Ray(new Vec3(0, 0, 0), new Vec3(0, 0, 1)))).toBeNull();
  });

  it("lists exactly the emissive spheres and triangles as lights, in order", () => {
    const lightSphere = new Sphere(new Vec3(0, 3, 0), 0.5, 2);
    const wall = new Sphere(new Vec3(1, 0, 0), 1, 0);
    const lightTri = new Triangle(new Vec3(0, 0, 0), new Vec3(2, 0, 0), new Vec3(0, 0, 2), 2);
    const scene = buildScene(
      description({ primitives: [wall, lightSphere, lightTri] }),
    );
    expect(scene.lights.map((l) => l.shape)).toEqual([lightSphere, lightTri]);
    const [sphereLight, triangleLight] = scene.lights as [Light, Light];
    expect(sphereLight.area).toBeCloseTo(4 * Math.PI * 0.25, 12);
    expect(triangleLight.area).toBeCloseTo(2, 12);
    expect(sphereLight.radiance).toEqual(new Vec3(4, 4, 4));
  });

  it("keeps the primitives in the BVH and the planes outside it", () => {
    const sphere = new Sphere(new Vec3(0, 0, 0), 1, 0);
    const plane = new Plane(new Vec3(0, -3, 0), new Vec3(0, 1, 0), 0);
    const scene = buildScene(description({ primitives: [sphere], planes: [plane] }));
    expect(scene.bvh.prims).toEqual([sphere]);
    expect(scene.planes).toEqual([plane]);
    const hit = intersectBvh(scene.bvh, new Ray(new Vec3(0, 0, 5), new Vec3(0, 0, -1)));
    expect(hit?.t).toBeCloseTo(4, 9);
  });

  it("rejects a material index outside the table", () => {
    const sphere = new Sphere(new Vec3(0, 0, 0), 1, materials.length);
    expect(() => buildScene(description({ primitives: [sphere] }))).toThrow(RangeError);
    const plane = new Plane(new Vec3(0, 0, 0), new Vec3(0, 1, 0), materials.length);
    expect(() => buildScene(description({ planes: [plane] }))).toThrow(RangeError);
  });

  it("rejects an emissive plane because it has no area to sample", () => {
    const plane = new Plane(new Vec3(0, 0, 0), new Vec3(0, 1, 0), 2);
    expect(() => buildScene(description({ planes: [plane] }))).toThrow(/emissive planes/);
  });

  it("rejects a background that is not a finite non-negative colour", () => {
    expect(() => buildScene(description({ background: new Vec3(-0.1, 0, 0) }))).toThrow(
      RangeError,
    );
    expect(() => buildScene(description({ background: new Vec3(NaN, 0, 0) }))).toThrow(
      RangeError,
    );
    expect(() => buildScene(description({ background: new Vec3(0, Infinity, 0) }))).toThrow(
      RangeError,
    );
  });

  it("copies the primitive, plane and material lists", () => {
    const planes = [new Plane(new Vec3(0, 0, 0), new Vec3(0, 1, 0), 0)];
    const mats = [...materials];
    const scene = buildScene(description({ planes, materials: mats }));
    planes.pop();
    mats.pop();
    expect(scene.planes).toHaveLength(1);
    expect(scene.materials).toHaveLength(materials.length);
  });
});

describe("sampleLight", () => {
  it("samples sphere lights on the surface, with the surface normal", () => {
    fc.assert(
      fc.property(
        vecArb,
        fc.double({ min: 0.1, max: 3, noNaN: true }),
        fc.integer({ min: 0, max: 0xffffffff }),
        (center, radius, seed) => {
          const sphere = new Sphere(center, radius, 2);
          const scene = buildScene(description({ primitives: [sphere] }));
          const light = scene.lights[0]!;
          const rng = Rng.forPixel(seed, 0, 0, 0);
          for (let i = 0; i < 20; i++) {
            const s = sampleLight(light, rng);
            const offset = s.point.sub(center);
            expect(offset.length()).toBeCloseTo(radius, 9);
            expect(s.normal.length()).toBeCloseTo(1, 9);
            expect(s.normal.nearlyEquals(offset.scale(1 / radius), 1e-9)).toBe(true);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it("samples triangle lights inside the triangle, with its geometric normal", () => {
    fc.assert(
      fc.property(triangleArb, fc.integer({ min: 0, max: 0xffffffff }), (tri, seed) => {
        const scene = buildScene(
          description({ primitives: [tri] }),
        );
        const light = scene.lights[0]!;
        const rng = Rng.forPixel(seed, 1, 2, 3);
        const normal = tri.b.sub(tri.a).cross(tri.c.sub(tri.a)).normalize();
        for (let i = 0; i < 20; i++) {
          const s = sampleLight(light, rng);
          const [u, v] = barycentric(tri, s.point);
          expect(u).toBeGreaterThanOrEqual(-1e-9);
          expect(v).toBeGreaterThanOrEqual(-1e-9);
          expect(u + v).toBeLessThanOrEqual(1 + 1e-9);
          expect(Math.abs(s.normal.dot(normal))).toBeCloseTo(1, 9);
        }
      }),
      { numRuns: 100 },
    );
  });
});
