import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  AABB,
  BVH_MAX_PRIMITIVES,
  EPS,
  Ray,
  Rng,
  Sphere,
  Triangle,
  Vec3,
  buildBvh,
  bvhStats,
  intersectBvh,
  type BoundedPrimitive,
  type Hit,
} from "../src/index.js";

const BVH_MAX_DEPTH = 64;

/** Uniform number in `[lo, hi)` drawn from `rng`. */
function uniform(rng: Rng, lo: number, hi: number): number {
  return lo + (hi - lo) * rng.next();
}

/** Random vector with components in `[lo, hi)`. */
function randomVec(rng: Rng, lo: number, hi: number): Vec3 {
  return new Vec3(uniform(rng, lo, hi), uniform(rng, lo, hi), uniform(rng, lo, hi));
}

/**
 * Deterministic scene of `size` spheres and triangles derived from `seed`.
 * About one primitive in seven is a repeat of an earlier one, so ties in `t`
 * with different `primId` values occur.
 */
function randomScene(seed: number, size: number): BoundedPrimitive[] {
  const rng = Rng.forPixel(seed, 1, 2, 3);
  const prims: BoundedPrimitive[] = [];
  for (let i = 0; i < size; i++) {
    if (i > 0 && rng.next() < 1 / 7) {
      prims.push(prims[Math.floor(rng.next() * i)]!);
    } else if (rng.next() < 0.5) {
      prims.push(new Sphere(randomVec(rng, -10, 10), uniform(rng, 0.05, 3), 0));
    } else {
      const a = randomVec(rng, -10, 10);
      const b = a.add(randomVec(rng, -4, 4));
      const c = a.add(randomVec(rng, -4, 4));
      prims.push(new Triangle(a, b, c, 0));
    }
  }
  return prims;
}

/**
 * Random ray for the scene `prims`. Some rays point at a primitive's bounding
 * box centre, some have zero direction components (axis-aligned), some have a
 * finite `tMax`, and some have a zero direction.
 */
function randomRay(seed: number, prims: readonly BoundedPrimitive[]): Ray {
  const rng = Rng.forPixel(seed, 4, 5, 6);
  const origin = randomVec(rng, -12, 12);
  const roll = rng.next();
  let dir: Vec3;
  if (roll < 0.25 && prims.length > 0) {
    const box = prims[Math.floor(rng.next() * prims.length)]!.bounds();
    const centre = box.min.add(box.max).scale(0.5);
    dir = centre.sub(origin);
  } else if (roll < 0.5) {
    const comp = (): number => (rng.next() < 1 / 3 ? 0 : uniform(rng, -1, 1));
    dir = new Vec3(comp(), comp(), comp());
  } else if (roll < 0.55) {
    dir = new Vec3(0, 0, 0);
  } else {
    dir = randomVec(rng, -1, 1);
  }
  const tMin = rng.next() < 0.5 ? 0 : EPS;
  const tMax = rng.next() < 0.5 ? Infinity : uniform(rng, 1, 50);
  return new Ray(origin, dir, tMin, tMax);
}

/**
 * Reference answer: scan every primitive in order and keep the strictly
 * closest hit, so among equal `t` the lowest index wins.
 */
function bruteForce(prims: readonly BoundedPrimitive[], ray: Ray): Hit | null {
  let best: Hit | null = null;
  for (let i = 0; i < prims.length; i++) {
    const hit = prims[i]!.intersect(ray);
    if (hit !== null && (best === null || hit.t < best.t)) {
      best = { ...hit, primId: i };
    }
  }
  return best;
}

/** Checks the structural invariants of a built hierarchy of `n` primitives. */
function expectWellFormed(n: number, stats: ReturnType<typeof bvhStats>): void {
  expect(stats.depth).toBeLessThanOrEqual(BVH_MAX_DEPTH);
  if (n === 0) {
    expect(stats).toEqual({ nodes: 0, leaves: 0, depth: 0 });
    return;
  }
  // A full binary tree: every interior node has two children.
  expect(stats.nodes).toBe(2 * stats.leaves - 1);
  expect(stats.leaves).toBeLessThanOrEqual(n);
  expect(stats.leaves).toBeGreaterThanOrEqual(Math.ceil(n / 4));
}

/** Sphere of radius 1 at `c` with material 0. */
function unitSphere(c: Vec3): Sphere {
  return new Sphere(c, 1, 0);
}

describe("buildBvh and intersectBvh with no or one primitive", () => {
  it("an empty BVH has no nodes and never hits", () => {
    const bvh = buildBvh([]);
    expect(bvhStats(bvh)).toEqual({ nodes: 0, leaves: 0, depth: 0 });
    expect(intersectBvh(bvh, new Ray(new Vec3(0, 0, -5), new Vec3(0, 0, 1)))).toBeNull();
  });

  it("a single primitive is one leaf at depth 0 and reports primId 0", () => {
    const sphere = unitSphere(new Vec3(0, 0, 0));
    const bvh = buildBvh([sphere]);
    expect(bvhStats(bvh)).toEqual({ nodes: 1, leaves: 1, depth: 0 });

    const ray = new Ray(new Vec3(0, 0, -5), new Vec3(0, 0, 1), EPS);
    const hit = intersectBvh(bvh, ray);
    const direct = sphere.intersect(ray);
    expect(hit).not.toBeNull();
    expect(hit!.t).toBe(direct!.t);
    expect(hit!.primId).toBe(0);
    expect(hit!.normal.nearlyEquals(direct!.normal, 0)).toBe(true);
  });

  it("a single primitive misses rays that miss it", () => {
    const bvh = buildBvh([unitSphere(new Vec3(0, 0, 0))]);
    expect(intersectBvh(bvh, new Ray(new Vec3(3, 0, -5), new Vec3(0, 0, 1)))).toBeNull();
    expect(intersectBvh(bvh, new Ray(new Vec3(0, 0, -5), new Vec3(0, 0, -1)))).toBeNull();
  });
});

describe("buildBvh with identical primitives", () => {
  it("stacked identical spheres build without unbounded recursion", () => {
    const prims = Array.from({ length: 300 }, () => unitSphere(new Vec3(0, 0, 0)));
    const bvh = buildBvh(prims);
    const stats = bvhStats(bvh);
    expectWellFormed(prims.length, stats);
    expect(stats.depth).toBeGreaterThan(0);
  });

  it("identical triangles build within the depth limit", () => {
    const tri = new Triangle(new Vec3(0, 0, 0), new Vec3(1, 0, 0), new Vec3(0, 1, 0), 0);
    const prims = Array.from({ length: 500 }, () => tri);
    expectWellFormed(prims.length, bvhStats(buildBvh(prims)));
  });

  it("returns the lowest primId among identical primitives at equal t", () => {
    const sphere = unitSphere(new Vec3(0, 0, 0));
    const prims = Array.from({ length: 50 }, () => sphere);
    const bvh = buildBvh(prims);
    const hit = intersectBvh(bvh, new Ray(new Vec3(0, 0, -5), new Vec3(0, 0, 1), EPS));
    expect(hit).not.toBeNull();
    expect(hit!.primId).toBe(0);
  });
});

describe("buildBvh depth and size limits", () => {
  it("keeps depth within 64 for geometrically spaced primitives", () => {
    // Each sphere sits far beyond the previous one, so SAH peels off one at a time.
    const prims = Array.from({ length: 300 }, (_, k) => unitSphere(new Vec3(1.3 ** k, 0, 0)));
    const bvh = buildBvh(prims);
    expectWellFormed(prims.length, bvhStats(bvh));
    const ray = new Ray(new Vec3(-5, 0, 0), new Vec3(1, 0, 0), 0);
    expect(intersectBvh(bvh, ray)).toEqual(bruteForce(prims, ray));
  });

  it("rejects more primitives than the explicit limit", () => {
    const box = new AABB(new Vec3(0, 0, 0), new Vec3(1, 1, 1));
    const stub: BoundedPrimitive = { bounds: () => box, intersect: () => null };
    const tooMany = new Array<BoundedPrimitive>(BVH_MAX_PRIMITIVES + 1).fill(stub);
    expect(() => buildBvh(tooMany)).toThrow(RangeError);
  });

  it("a ray with a zero direction never hits", () => {
    const bvh = buildBvh(randomScene(7, 40));
    expect(intersectBvh(bvh, new Ray(new Vec3(0, 0, 0), new Vec3(0, 0, 0)))).toBeNull();
  });
});

describe("intersectBvh agrees with brute force (B1)", () => {
  it("returns the same closest t and primId for random scenes and rays", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 300 }),
        fc.integer(),
        fc.integer(),
        (size, sceneSeed, raySeed) => {
          const prims = randomScene(sceneSeed, size);
          const bvh = buildBvh(prims);
          expectWellFormed(size, bvhStats(bvh));
          for (let r = 0; r < 16; r++) {
            const ray = randomRay(raySeed + r, prims);
            const got = intersectBvh(bvh, ray);
            const want = bruteForce(prims, ray);
            if (want === null) {
              expect(got).toBeNull();
              continue;
            }
            expect(got).not.toBeNull();
            expect(got!.t).toBe(want.t);
            expect(got!.primId).toBe(want.primId);
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});
