import { Camera } from "./camera.js";
import { emissive, glass, lambertian, metal, type Material } from "./material.js";
import { hash32, Rng } from "./rng.js";
import { MAX_SEED } from "./render.js";
import { buildScene, type Scene } from "./scene.js";
import { Plane, Sphere, Triangle } from "./shapes.js";
import { assertInteger } from "./validate.js";
import { Vec3 } from "./vec3.js";

/** Identifiers of the built-in scenes. */
export type SceneId = "cornell" | "spheres" | "bvh-stress";

/** Summary of one built-in scene, as listed by the server. */
export interface SceneInfo {
  /** Identifier accepted by the server, such as `cornell`. */
  readonly id: SceneId;
  /** Human-readable name shown in the viewer. */
  readonly name: string;
  /** Number of primitives: bounded spheres and triangles plus planes. */
  readonly primitives: number;
}

/** Number of random spheres in the `spheres` scene. */
const FIELD_SPHERES = 200;

/** Quads per side of the terrain grid in `bvh-stress`; each cell holds two triangles. */
const TERRAIN_CELLS = 50;

/** Largest 32-bit value plus one, the divisor that maps a hash onto `[0, 1)`. */
const TWO_POW_32 = 4294967296;

/**
 * Cornell box: five infinite walls with an open front facing the camera, a
 * quad light of two triangles under the ceiling, a glass and a metal sphere.
 */
export function cornell(): Scene {
  const white = 0;
  const red = 1;
  const green = 2;
  const light = 3;
  const glassId = 4;
  const metalId = 5;
  const materials: Material[] = [
    lambertian(new Vec3(0.73, 0.73, 0.73)),
    lambertian(new Vec3(0.65, 0.05, 0.05)),
    lambertian(new Vec3(0.12, 0.45, 0.15)),
    emissive(new Vec3(12, 12, 12)),
    glass(1.5),
    metal(new Vec3(0.9, 0.85, 0.7), 0.05),
  ];

  const planes = [
    new Plane(new Vec3(0, -1, 0), new Vec3(0, 1, 0), white),
    new Plane(new Vec3(0, 1, 0), new Vec3(0, -1, 0), white),
    new Plane(new Vec3(0, 0, -1), new Vec3(0, 0, 1), white),
    new Plane(new Vec3(-1, 0, 0), new Vec3(1, 0, 0), red),
    new Plane(new Vec3(1, 0, 0), new Vec3(-1, 0, 0), green),
  ];

  // The light sits just under the ceiling plane so that it is hit before it.
  const y = 0.999;
  const p0 = new Vec3(-0.3, y, -0.3);
  const p1 = new Vec3(0.3, y, -0.3);
  const p2 = new Vec3(0.3, y, 0.3);
  const p3 = new Vec3(-0.3, y, 0.3);
  const primitives = [
    new Triangle(p0, p1, p2, light),
    new Triangle(p0, p2, p3, light),
    new Sphere(new Vec3(-0.45, -0.55, -0.3), 0.4, glassId),
    new Sphere(new Vec3(0.4, -0.6, 0.2), 0.4, metalId),
  ];

  return buildScene({
    primitives,
    planes,
    materials,
    background: new Vec3(0, 0, 0),
    // Outside the open front, far enough that the ceiling light falls inside
    // the field of view and all five walls fit in the frame.
    camera: new Camera({
      from: new Vec3(0, 0, 3.5),
      at: new Vec3(0, 0, -1),
      up: new Vec3(0, 1, 0),
      vfovDeg: 40,
      aspect: 4 / 3,
      aperture: 0,
    }),
  });
}

/**
 * Field of {@link FIELD_SPHERES} random spheres resting on a grey floor and
 * lit by one large emissive sphere overhead. The layout is a pure function of
 * `seed`: the same seed always gives the same scene.
 *
 * @throws {RangeError} if `seed` is not an integer in `[0, 2³²)`.
 */
export function spheres(seed: number): Scene {
  assertInteger(seed, "seed", 0, MAX_SEED);
  const rng = Rng.forPixel(seed, 0, 0, 0);

  const palette: Material[] = [
    lambertian(new Vec3(0.8, 0.3, 0.3)),
    lambertian(new Vec3(0.3, 0.6, 0.8)),
    lambertian(new Vec3(0.9, 0.9, 0.5)),
    metal(new Vec3(0.85, 0.85, 0.9), 0.1),
    metal(new Vec3(0.9, 0.6, 0.3), 0.4),
    glass(1.5),
  ];
  const ground = palette.length;
  const light = ground + 1;
  const materials: Material[] = [
    ...palette,
    lambertian(new Vec3(0.5, 0.5, 0.5)),
    emissive(new Vec3(6, 6, 6)),
  ];

  const primitives: Sphere[] = [new Sphere(new Vec3(0, 6, 0), 1.5, light)];
  for (let i = 0; i < FIELD_SPHERES; i++) {
    const radius = 0.2 + 0.5 * rng.next();
    const x = -8 + 16 * rng.next();
    const z = -8 + 16 * rng.next();
    const materialId = Math.floor(rng.next() * palette.length);
    // Centre at `radius - 1` puts the sphere on the floor at y = -1.
    primitives.push(new Sphere(new Vec3(x, radius - 1, z), radius, materialId));
  }

  return buildScene({
    primitives,
    planes: [new Plane(new Vec3(0, -1, 0), new Vec3(0, 1, 0), ground)],
    materials,
    background: new Vec3(0.2, 0.25, 0.35),
    camera: new Camera({
      from: new Vec3(0, 1.5, 12),
      at: new Vec3(0, -0.2, 0),
      up: new Vec3(0, 1, 0),
      vfovDeg: 40,
      aspect: 4 / 3,
      aperture: 0,
    }),
  });
}

/**
 * Terrain of `2 · 50² = 5 000` triangles, height-jittered by an integer hash,
 * plus one emissive sphere above it. It exists to make the BVH matter. The
 * scene is deterministic: it has no random state and no trigonometry.
 */
export function bvhStress(): Scene {
  const ground = 0;
  const light = 1;
  const materials: Material[] = [
    lambertian(new Vec3(0.5, 0.55, 0.45)),
    emissive(new Vec3(8, 8, 8)),
  ];

  const side = TERRAIN_CELLS + 1;
  const vertices: Vec3[] = [];
  for (let j = 0; j < side; j++) {
    for (let i = 0; i < side; i++) {
      const height = (0.8 * hash32(i, j, 0x7e44, 0)) / TWO_POW_32;
      vertices.push(
        new Vec3(-5 + (10 * i) / TERRAIN_CELLS, height, -5 + (10 * j) / TERRAIN_CELLS),
      );
    }
  }
  const at = (i: number, j: number): Vec3 => vertices[j * side + i]!;

  const primitives: (Sphere | Triangle)[] = [new Sphere(new Vec3(0, 8, 0), 1.5, light)];
  for (let j = 0; j < TERRAIN_CELLS; j++) {
    for (let i = 0; i < TERRAIN_CELLS; i++) {
      const a = at(i, j);
      const b = at(i + 1, j);
      const c = at(i, j + 1);
      const d = at(i + 1, j + 1);
      primitives.push(new Triangle(a, b, c, ground), new Triangle(b, d, c, ground));
    }
  }

  return buildScene({
    primitives,
    planes: [],
    materials,
    background: new Vec3(0.1, 0.12, 0.18),
    camera: new Camera({
      from: new Vec3(0, 3, 9),
      at: new Vec3(0, 0, 0),
      up: new Vec3(0, 1, 0),
      vfovDeg: 45,
      aspect: 4 / 3,
      aperture: 0,
    }),
  });
}

/**
 * Lists the built-in scenes in a fixed order, with the primitive count of
 * each. Every scene is built with its default layout (`spheres` uses seed 0).
 */
export function listScenes(): SceneInfo[] {
  return [
    summarize("cornell", "Cornell box", cornell()),
    summarize("spheres", "Sphere field", spheres(0)),
    summarize("bvh-stress", "BVH stress terrain", bvhStress()),
  ];
}

/** Summary of a built scene under the given identifier and name. */
function summarize(id: SceneId, name: string, scene: Scene): SceneInfo {
  return { id, name, primitives: scene.bvh.prims.length + scene.planes.length };
}
