import { describe, expect, it } from "vitest";

import {
  Ray,
  Rng,
  Sphere,
  Triangle,
  bvhStress,
  cornell,
  intersectBvh,
  listScenes,
  renderTile,
  spheres,
  tilesFor,
  type Hit,
  type Scene,
  type Settings,
} from "../src/index.js";

/** Largest 32-bit seed, the upper bound accepted by `spheres`. */
const MAX_SEED = 0xffffffff;

/** Settings of the smoke render: an 8×6 image at one sample per pixel. */
const SMOKE: Settings = { width: 8, height: 6, samplesPerPass: 1, passes: 1, maxDepth: 8, seed: 1 };

/** Built-in scenes that are rendered in the smoke test. */
const BUILT_IN: readonly (readonly [string, () => Scene])[] = [
  ["cornell", cornell],
  ["spheres", () => spheres(1)],
  ["bvh-stress", bvhStress],
];

describe.each(BUILT_IN)("built-in scene %s", (_name, build) => {
  it("renders an 8×6 image at 1 spp with finite, non-negative values", () => {
    const scene = build();
    const [tile] = tilesFor(SMOKE.width, SMOKE.height, SMOKE.width);
    const out = renderTile(scene, SMOKE, tile!, 0);

    expect(out.length).toBe(SMOKE.width * SMOKE.height * 3);
    expect(out.every((v) => Number.isFinite(v) && v >= 0)).toBe(true);
    expect(out.some((v) => v > 0)).toBe(true);
  });
});

describe("listScenes", () => {
  it("lists every built-in scene with its name and primitive count", () => {
    expect(listScenes()).toEqual([
      { id: "cornell", name: "Cornell box", primitives: 9 },
      { id: "spheres", name: "Sphere field", primitives: 202 },
      { id: "bvh-stress", name: "BVH stress terrain", primitives: 5001 },
    ]);
  });
});

describe("cornell", () => {
  it("has two emissive triangles as lights, two glass or metal spheres and five walls", () => {
    const scene = cornell();
    expect(scene.lights.length).toBe(2);
    expect(scene.bvh.prims.filter((p) => p instanceof Sphere).length).toBe(2);
    expect(scene.planes.length).toBe(5);
  });
});

/** Closest hit of a ray over the bounded primitives and every plane of `scene`. */
function closestHit(scene: Scene, ray: Ray): Hit | null {
  let best = intersectBvh(scene.bvh, ray);
  for (const plane of scene.planes) {
    const hit = plane.intersect(ray);
    if (hit !== null && (best === null || hit.t < best.t)) {
      best = hit;
    }
  }
  return best;
}

describe("cornell camera", () => {
  // Material ids of the Cornell box, in the order they are declared in cornell().
  const WHITE = 0;
  const RED = 1;
  const GREEN = 2;
  const LIGHT = 3;

  const scene = cornell();
  const rng = Rng.forPixel(1, 0, 0, 0);

  it("sees the white back wall through the centre of the image", () => {
    const hit = closestHit(scene, scene.camera.ray(0.5, 0.5, rng));
    expect(hit?.materialId).toBe(WHITE);
    expect(hit?.point.z).toBeCloseTo(-1, 9);
  });

  it.each([
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1],
  ])("corner (%s, %s) hits a side wall inside the box cross-section", (s, t) => {
    const hit = closestHit(scene, scene.camera.ray(s, t, rng));
    expect([RED, GREEN]).toContain(hit?.materialId);
    expect(Math.abs(hit!.point.x)).toBeLessThanOrEqual(1 + 1e-9);
    expect(Math.abs(hit!.point.y)).toBeLessThanOrEqual(1 + 1e-9);
  });

  it("shows the ceiling light somewhere on the vertical centre line", () => {
    const rows = Array.from({ length: 101 }, (_, i) => i / 100);
    const materials = rows.map((t) => closestHit(scene, scene.camera.ray(0.5, t, rng))?.materialId);
    expect(materials).toContain(LIGHT);
  });
});

describe("spheres", () => {
  it("is a pure function of the seed", () => {
    const a = spheres(42);
    const b = spheres(42);
    expect(a.bvh.bounds).toEqual(b.bvh.bounds);
    expect(a.bvh.order).toEqual(b.bvh.order);
  });

  it("gives a different layout for different seeds", () => {
    expect(spheres(1).bvh.bounds).not.toEqual(spheres(2).bvh.bounds);
  });

  it("holds 200 random spheres plus one emissive sphere", () => {
    expect(spheres(0).bvh.prims.length).toBe(201);
  });

  it("accepts the boundary seeds", () => {
    expect(() => spheres(0)).not.toThrow();
    expect(() => spheres(MAX_SEED)).not.toThrow();
  });

  it.each([-1, MAX_SEED + 1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "rejects seed %s with a RangeError",
    (seed) => {
      expect(() => spheres(seed)).toThrow(RangeError);
    },
  );
});

describe("bvhStress", () => {
  it("is a deterministic terrain of exactly 5 000 triangles", () => {
    const scene = bvhStress();
    const triangles = scene.bvh.prims.filter((p) => p instanceof Triangle);
    expect(triangles.length).toBe(5000);
    expect(scene.bvh.prims.length - triangles.length).toBe(1);
  });

  it("builds identical hierarchies on every call", () => {
    const a = bvhStress();
    const b = bvhStress();
    expect(a.bvh.bounds).toEqual(b.bvh.bounds);
    expect(a.bvh.stats).toEqual(b.bvh.stats);
  });
});
