import { buildBvh, type Bvh } from "./bvh.js";
import { Camera } from "./camera.js";
import { assertFiniteVec } from "./finite.js";
import type { Material } from "./material.js";
import { randomUnitVector, sampleTriangle } from "./sampling.js";
import type { Rng } from "./rng.js";
import { Plane, Sphere, Triangle } from "./shapes.js";
import { Vec3 } from "./vec3.js";

/** Everything needed to build a {@link Scene}. */
export interface SceneDescription {
  /** Bounded primitives (spheres and triangles), stored in the BVH. */
  readonly primitives: readonly (Sphere | Triangle)[];
  /** Infinite planes, tested outside the BVH. Must not be emissive. */
  readonly planes: readonly Plane[];
  /** Material table; primitives and planes refer to it by index. */
  readonly materials: readonly Material[];
  /** Constant radiance seen along rays that escape the scene. Finite, non-negative. */
  readonly background: Vec3;
  /** Camera that generates the primary rays. */
  readonly camera: Camera;
}

/**
 * Emitting primitive that next-event estimation samples. Only spheres and
 * triangles with an emissive material are lights, because they have an area.
 */
export interface Light {
  /** The emitting sphere or triangle. */
  readonly shape: Sphere | Triangle;
  /** Surface area of `shape`, strictly positive. */
  readonly area: number;
  /** Radiance emitted by the shape's material, per channel and non-negative. */
  readonly radiance: Vec3;
}

/** A point sampled uniformly on a light, with the unit normal of the light there. */
export interface LightSample {
  /** Sampled point on the light surface. */
  readonly point: Vec3;
  /** Unit surface normal at `point`. Its sign is irrelevant: emitters are two-sided. */
  readonly normal: Vec3;
}

/**
 * A built scene: the BVH over the bounded primitives, the planes, the
 * material table, the light list, the background and the camera.
 */
export interface Scene {
  /** Hierarchy over the spheres and triangles; `bvh.prims` lists them. */
  readonly bvh: Bvh;
  /** Infinite planes, intersected by brute force next to the BVH. */
  readonly planes: readonly Plane[];
  /** Material table indexed by `materialId`. */
  readonly materials: readonly Material[];
  /** Emissive spheres and triangles, in primitive order. */
  readonly lights: readonly Light[];
  /** Radiance along rays that escape the scene. */
  readonly background: Vec3;
  /** Camera that generates the primary rays. */
  readonly camera: Camera;
}

/**
 * Validates `description` and builds the scene: the BVH over the primitives
 * and the list of lights (every sphere or triangle whose material is emissive).
 *
 * @throws {RangeError} if a `materialId` is outside the material table, a
 *   plane has an emissive material, or the background is not a finite,
 *   non-negative colour.
 */
export function buildScene(description: SceneDescription): Scene {
  const { primitives, planes, materials, background, camera } = description;
  assertFiniteVec(background, "scene background");
  if (![background.x, background.y, background.z].every((c) => c >= 0)) {
    throw new RangeError("scene background must be non-negative");
  }

  for (const plane of planes) {
    if (materialAt(materials, plane.materialId).kind === "emissive") {
      throw new RangeError("emissive planes are not supported; use a sphere or triangle light");
    }
  }

  const lights: Light[] = [];
  for (const shape of primitives) {
    const material = materialAt(materials, shape.materialId);
    if (material.kind === "emissive") {
      lights.push({
        shape,
        area: shapeArea(shape),
        radiance: material.radiance,
      });
    }
  }

  return {
    bvh: buildBvh(primitives),
    planes: [...planes],
    materials: [...materials],
    lights,
    background,
    camera,
  };
}

/**
 * Draws a point uniformly on the surface of `light` (area measure). The
 * probability density is `1 / light.area` per unit area.
 */
export function sampleLight(light: Light, rng: Rng): LightSample {
  const shape = light.shape;
  if (shape instanceof Sphere) {
    const normal = randomUnitVector(rng);
    return { point: shape.center.add(normal.scale(shape.radius)), normal };
  }
  const normal = shape.b.sub(shape.a).cross(shape.c.sub(shape.a)).normalize();
  return { point: sampleTriangle(shape.a, shape.b, shape.c, rng), normal };
}

/** Looks up a material, rejecting indices outside the table. */
function materialAt(materials: readonly Material[], materialId: number): Material {
  const material = materials[materialId];
  if (material === undefined) {
    throw new RangeError(`materialId ${materialId} is not in the material table`);
  }
  return material;
}

/** Surface area of a sphere `4πr²` or a triangle `|(b-a)×(c-a)|/2`. */
function shapeArea(shape: Sphere | Triangle): number {
  if (shape instanceof Sphere) {
    return 4 * Math.PI * shape.radius * shape.radius;
  }
  return shape.b.sub(shape.a).cross(shape.c.sub(shape.a)).length() / 2;
}
