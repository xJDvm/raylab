import { intersectBvh } from "./bvh.js";
import { Ray } from "./ray.js";
import { scatter } from "./material.js";
import type { Rng } from "./rng.js";
import type { Hit } from "./shapes.js";
import { sampleLight, type Scene } from "./scene.js";
import { EPS, Vec3 } from "./vec3.js";

/** Largest accepted `maxDepth`, the number of surface vertices along a path. */
export const MAX_DEPTH = 256;

/** Luminance above which a sample is scaled down, unless the caller overrides it. */
export const DEFAULT_MAX_SAMPLE_LUMINANCE = 20;

/** Number of vertices after which Russian roulette may terminate a path. */
const ROULETTE_DEPTH = 3;

/** Upper bound on the Russian roulette survival probability. */
const ROULETTE_MAX_SURVIVAL = 0.95;

/**
 * Fraction of the shadow segment kept clear before its target, so the
 * sampled light surface does not occlude its own shadow ray.
 */
const SHADOW_CLEARANCE = 1e-4;

/** Rec. 709 luminance weights for linear RGB. */
const LUMA = [0.2126, 0.7152, 0.0722] as const;

const BLACK = new Vec3(0, 0, 0);
const WHITE = new Vec3(1, 1, 1);

/** Options of {@link radiance}. */
export interface RadianceOptions {
  /** Maximum number of surface vertices on a path, an integer in `[1, 256]`. */
  readonly maxDepth: number;
  /** Samples brighter than this luminance are scaled down to it. Defaults to 20. */
  readonly maxSampleLuminance?: number;
}

/**
 * Counters filled in by {@link radiance}. The caller owns the object and may
 * reuse it across samples to accumulate totals.
 */
export interface IntegratorStats {
  /**
   * Samples dropped because their radiance or ray was not finite, or
   * because a ray had a zero direction.
   */
  invalidSamples: number;
}

/**
 * Estimates the linear RGB radiance arriving along `ray` by path tracing.
 *
 * Lambertian vertices use next-event estimation: one light is chosen
 * uniformly and sampled by area, and its contribution is added through a
 * shadow ray. Emitters found by a path are counted only when the previous
 * vertex was not lambertian, so a light is never counted twice. Russian
 * roulette starts after {@link ROULETTE_DEPTH} vertices. Each sample is
 * clamped to `maxSampleLuminance` (colour scaled, hue kept). A sample whose
 * radiance or ray is not finite is replaced by black and counted in
 * `stats.invalidSamples`.
 *
 * The result is always finite and non-negative (invariant I1).
 *
 * @throws {RangeError} if `maxDepth` is not an integer in `[1, 256]` or
 *   `maxSampleLuminance` is not a positive finite number.
 */
export function radiance(
  scene: Scene,
  ray: Ray,
  rng: Rng,
  options: RadianceOptions,
  stats: IntegratorStats,
): Vec3 {
  const { maxDepth } = options;
  if (!Number.isInteger(maxDepth) || maxDepth < 1 || maxDepth > MAX_DEPTH) {
    throw new RangeError(`maxDepth must be an integer in [1, ${MAX_DEPTH}]`);
  }
  const maxLuminance = options.maxSampleLuminance ?? DEFAULT_MAX_SAMPLE_LUMINANCE;
  if (!(maxLuminance > 0) || !Number.isFinite(maxLuminance)) {
    throw new RangeError("maxSampleLuminance must be a positive finite number");
  }

  const sample = trace(scene, ray, rng, maxDepth);
  if (sample === null || !isFiniteVec(sample)) {
    stats.invalidSamples++;
    return BLACK;
  }
  return clampLuminance(sample, maxLuminance);
}

/**
 * Walks one path and returns its radiance estimate, or `null` when the path
 * starts from a ray that is not usable. The estimate may still be non-finite
 * if the scene produced such values; {@link radiance} checks for that.
 */
function trace(scene: Scene, camera: Ray, rng: Rng, maxDepth: number): Vec3 | null {
  let ray = camera;
  let throughput = WHITE;
  let sum = BLACK;
  let previousWasLambert = false;

  for (let vertex = 0; vertex < maxDepth; vertex++) {
    if (!isUsableRay(ray)) {
      return null;
    }
    const hit = closestHit(scene, ray);
    if (hit === null) {
      return sum.add(throughput.mul(scene.background));
    }

    const material = scene.materials[hit.materialId]!;
    if (material.kind === "emissive") {
      if (!previousWasLambert) {
        sum = sum.add(throughput.mul(material.radiance));
      }
      return sum;
    }
    if (material.kind === "lambert") {
      sum = sum.add(throughput.mul(directLight(scene, hit, material.albedo, rng)));
    }

    if (vertex >= ROULETTE_DEPTH) {
      const survival = Math.min(ROULETTE_MAX_SURVIVAL, maxComponent(throughput));
      if (!(survival > 0) || rng.next() >= survival) {
        return sum;
      }
      throughput = throughput.scale(1 / survival);
    }

    const next = scatter(material, ray, hit, rng);
    if (next === null) {
      return sum;
    }
    throughput = throughput.mul(next.attenuation);
    ray = next.ray;
    previousWasLambert = material.kind === "lambert";
  }
  return sum;
}

/**
 * Next-event estimate of the light reaching `hit` that leaves a Lambertian
 * surface of reflectance `albedo`, from one uniformly chosen light.
 *
 * With Lambert's BRDF `albedo / π` and a light-area density converted to
 * solid angle, the estimate is
 * `albedo/π · L_e · cosS · N · A · cosL / d²`, where `N` is the number of
 * lights, `A` the light area, and `d` the distance to the sampled point.
 */
function directLight(scene: Scene, hit: Hit, albedo: Vec3, rng: Rng): Vec3 {
  const count = scene.lights.length;
  if (count === 0) {
    return BLACK;
  }
  const light = scene.lights[Math.min(count - 1, Math.floor(rng.next() * count))]!;
  const sample = sampleLight(light, rng);

  const toLight = sample.point.sub(hit.point);
  const distSq = toLight.lengthSquared();
  if (!(distSq > 0) || !Number.isFinite(distSq)) {
    return BLACK;
  }
  const wi = toLight.scale(1 / Math.sqrt(distSq));
  const cosSurface = hit.normal.dot(wi);
  const cosLight = Math.abs(sample.normal.dot(wi));
  if (!(cosSurface > 0) || !(cosLight > 0)) {
    return BLACK;
  }

  // The shadow ray leaves the surface on the side `wi` points to, and stops
  // just short of the sampled point.
  const origin = hit.point.add(hit.normal.scale(EPS));
  const shadow = new Ray(origin, sample.point.sub(origin), 0, 1 - SHADOW_CLEARANCE);
  if (!isUsableRay(shadow) || occluded(scene, shadow)) {
    return BLACK;
  }

  const weight = (count * light.area * cosSurface * cosLight) / (Math.PI * distSq);
  return albedo.mul(light.radiance).scale(weight);
}

/** Closest hit among the BVH primitives and the planes, or `null`. */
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

/** True when some primitive or plane intersects `ray` within its interval. */
function occluded(scene: Scene, ray: Ray): boolean {
  if (intersectBvh(scene.bvh, ray) !== null) {
    return true;
  }
  return scene.planes.some((plane) => plane.intersect(ray) !== null);
}

/**
 * True when the origin and direction are finite and the direction is not
 * zero. Only such rays are passed to the intersection and scattering code,
 * which would otherwise throw or return meaningless results.
 */
function isUsableRay(ray: Ray): boolean {
  const { origin, dir } = ray;
  return (
    isFiniteVec(origin) && isFiniteVec(dir) && dir.lengthSquared() > 0
  );
}

/** True when every component of `v` is a finite number. */
function isFiniteVec(v: Vec3): boolean {
  return Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
}

/** Largest of the three components. */
function maxComponent(v: Vec3): number {
  return Math.max(v.x, v.y, v.z);
}

/** Scales `c` so its luminance does not exceed `max`, keeping its hue. */
function clampLuminance(c: Vec3, max: number): Vec3 {
  const luminance = LUMA[0] * c.x + LUMA[1] * c.y + LUMA[2] * c.z;
  return luminance > max ? c.scale(max / luminance) : c;
}
