export const VERSION = "0.1.0";

export { EPS, Vec3 } from "./vec3.js";
export { Ray } from "./ray.js";
export { Rng, hash32 } from "./rng.js";
export { AABB } from "./aabb.js";
export { BVH_MAX_PRIMITIVES, buildBvh, bvhStats, intersectBvh } from "./bvh.js";
export type { Bvh, BvhStats, BoundedPrimitive } from "./bvh.js";
export { Plane, Sphere, Triangle } from "./shapes.js";
export type { Hit } from "./shapes.js";
export { Camera } from "./camera.js";
export type { CameraOptions } from "./camera.js";
export { emissive, glass, lambertian, metal, scatter } from "./material.js";
export type {
  Emissive,
  Glass,
  Lambertian,
  Material,
  Metal,
  Scatter,
} from "./material.js";
export { buildScene, sampleLight } from "./scene.js";
export type { Light, LightSample, Scene, SceneDescription } from "./scene.js";
export {
  DEFAULT_MAX_SAMPLE_LUMINANCE,
  MAX_DEPTH,
  radiance,
} from "./integrator.js";
export type { IntegratorStats, RadianceOptions } from "./integrator.js";
export {
  MAX_IMAGE_SIZE,
  MAX_PASSES,
  MAX_SAMPLES_PER_PASS,
  MAX_SEED,
  renderTile,
  tilesFor,
} from "./render.js";
export type { Settings, Tile } from "./render.js";
export { Accumulator, noiseEstimate } from "./image.js";
export { bvhStress, cornell, listScenes, spheres } from "./scenes.js";
export type { SceneId, SceneInfo } from "./scenes.js";
export { SceneError, parseScene } from "./scene-schema.js";
