import { assertFiniteVec } from "./finite.js";
import { Ray } from "./ray.js";
import type { Rng } from "./rng.js";
import type { Hit } from "./shapes.js";
import { EPS, Vec3 } from "./vec3.js";

/** Smallest index of refraction accepted for glass. */
const MIN_IOR = 1;

/** Largest index of refraction accepted for glass. */
const MAX_IOR = 3;

/** Squared length under which `n + p` is treated as degenerate in cosine sampling. */
const DEGENERATE_SQ = 1e-16;

/** Attenuation of a glass event: dielectrics absorb nothing. */
const WHITE = new Vec3(1, 1, 1);

/** Lambertian (diffuse) surface, scattering with a cosine-weighted lobe. */
export interface Lambertian {
  readonly kind: "lambert";
  /** Reflectance per channel, each in `[0, 1]`. */
  readonly albedo: Vec3;
}

/** Metal: mirror reflection perturbed by a random offset of size `fuzz`. */
export interface Metal {
  readonly kind: "metal";
  /** Reflectance per channel, each in `[0, 1]`. */
  readonly albedo: Vec3;
  /** Roughness in `[0, 1]`; `0` is a perfect mirror. */
  readonly fuzz: number;
}

/** Dielectric that reflects and refracts according to the Fresnel term. */
export interface Glass {
  readonly kind: "glass";
  /** Index of refraction in `[1, 3]`. */
  readonly ior: number;
}

/** Light source. It absorbs incident light and does not scatter it. */
export interface Emissive {
  readonly kind: "emissive";
  /** Emitted linear RGB radiance, each component non-negative and finite. */
  readonly radiance: Vec3;
}

/** One of the four supported surface models. */
export type Material = Lambertian | Metal | Glass | Emissive;

/** Outcome of a scattering event: the colour weight and the continuation ray. */
export interface Scatter {
  /** Per-channel weight applied to incoming radiance. */
  readonly attenuation: Vec3;
  /** Ray leaving the surface, of unit direction and offset from it by `EPS`. */
  readonly ray: Ray;
}

/**
 * Creates a Lambertian material.
 *
 * @throws {RangeError} if an albedo component is not a finite number in `[0, 1]`.
 */
export function lambertian(albedo: Vec3): Lambertian {
  assertUnitColour(albedo, "lambertian albedo");
  return { kind: "lambert", albedo };
}

/**
 * Creates a metal material.
 *
 * @throws {RangeError} if the albedo is invalid or `fuzz` is not in `[0, 1]`.
 */
export function metal(albedo: Vec3, fuzz: number): Metal {
  assertUnitColour(albedo, "metal albedo");
  if (!(fuzz >= 0 && fuzz <= 1)) {
    throw new RangeError("metal fuzz must lie in [0, 1]");
  }
  return { kind: "metal", albedo, fuzz };
}

/**
 * Creates a glass material.
 *
 * @throws {RangeError} if `ior` is not a finite number in `[1, 3]`.
 */
export function glass(ior: number): Glass {
  if (!(ior >= MIN_IOR && ior <= MAX_IOR)) {
    throw new RangeError(`glass ior must lie in [${MIN_IOR}, ${MAX_IOR}]`);
  }
  return { kind: "glass", ior };
}

/**
 * Creates an emissive material.
 *
 * @throws {RangeError} if a radiance component is not a finite, non-negative number.
 */
export function emissive(radiance: Vec3): Emissive {
  assertFiniteVec(radiance, "emissive radiance");
  if (radiance.x < 0 || radiance.y < 0 || radiance.z < 0) {
    throw new RangeError("emissive radiance must be non-negative");
  }
  return { kind: "emissive", radiance };
}

/**
 * Samples the outgoing direction of `material` at `hit` for incoming ray
 * `rayIn`, or returns `null` when the path ends there.
 *
 * - Lambertian: cosine-weighted hemisphere around `hit.normal`.
 * - Metal: mirror reflection plus `fuzz` times a random unit vector; `null`
 *   when the perturbed direction falls below the surface.
 * - Glass: Schlick's approximation chooses between reflection and refraction;
 *   total internal reflection always reflects.
 * - Emissive: always `null`, since emitters do not scatter.
 *
 * The continuation ray starts `EPS` away from the surface on the side it
 * leaves, and its direction is unit length. `rayIn.dir` must be non-zero.
 */
export function scatter(material: Material, rayIn: Ray, hit: Hit, rng: Rng): Scatter | null {
  switch (material.kind) {
    case "lambert":
      return {
        attenuation: material.albedo,
        ray: spawnRay(hit, cosineDirection(hit.normal, rng)),
      };
    case "metal":
      return scatterMetal(material, rayIn, hit, rng);
    case "glass":
      return scatterGlass(material, rayIn, hit, rng);
    case "emissive":
      return null;
  }
}

/** Perturbed mirror reflection; absorbed when it points into the surface. */
function scatterMetal(material: Metal, rayIn: Ray, hit: Hit, rng: Rng): Scatter | null {
  const reflected = rayIn.dir.normalize().reflect(hit.normal);
  const dir = reflected.add(randomUnitVector(rng).scale(material.fuzz));
  if (!(dir.dot(hit.normal) > 0)) {
    return null;
  }
  return { attenuation: material.albedo, ray: spawnRay(hit, dir.normalize()) };
}

/** Fresnel-weighted choice between reflection and refraction. */
function scatterGlass(material: Glass, rayIn: Ray, hit: Hit, rng: Rng): Scatter {
  const incident = rayIn.dir.normalize();
  const n = hit.normal;
  const cosI = Math.min(-incident.dot(n), 1);
  // A front-face hit enters the medium; a back-face hit leaves it.
  const etaRatio = hit.frontFace ? 1 / material.ior : material.ior;
  const refracted = incident.refract(n, etaRatio);
  if (refracted === null || rng.next() < schlick(cosI, material.ior)) {
    return { attenuation: WHITE, ray: spawnRay(hit, incident.reflect(n)) };
  }
  return { attenuation: WHITE, ray: spawnRay(hit, refracted) };
}

/**
 * Schlick's approximation of the Fresnel reflectance `R0 + (1 - R0)(1 - cos)^5`
 * with `R0 = ((1 - ior) / (1 + ior))²`. The result lies in `[R0, 1]`.
 */
function schlick(cosine: number, ior: number): number {
  const r0 = ((1 - ior) / (1 + ior)) ** 2;
  return r0 + (1 - r0) * (1 - cosine) ** 5;
}

/**
 * Builds the continuation ray from `hit.point`, pushed by `EPS` to the side
 * of the surface that `dir` points to, so it does not re-hit the same surface.
 */
function spawnRay(hit: Hit, dir: Vec3): Ray {
  const offset = hit.normal.scale(dir.dot(hit.normal) >= 0 ? EPS : -EPS);
  return new Ray(hit.point.add(offset), dir);
}

/**
 * Cosine-weighted direction about `n`, obtained by normalising `n + p` for a
 * uniform unit vector `p`. The result is always in the hemisphere of `n`.
 */
function cosineDirection(n: Vec3, rng: Rng): Vec3 {
  const d = n.add(randomUnitVector(rng));
  const lenSq = d.lengthSquared();
  // `p ≈ -n` makes `n + p` vanish. That is a measure-zero case, so use `n`.
  if (!(lenSq > DEGENERATE_SQ)) {
    return n;
  }
  const dir = d.scale(1 / Math.sqrt(lenSq));
  return dir.dot(n) > 0 ? dir : n;
}

/** Uniform random point on the unit sphere (Marsaglia's height-and-angle method). */
function randomUnitVector(rng: Rng): Vec3 {
  const z = 2 * rng.next() - 1;
  const phi = 2 * Math.PI * rng.next();
  const r = Math.sqrt(1 - z * z);
  return new Vec3(r * Math.cos(phi), r * Math.sin(phi), z);
}

/** @throws {RangeError} unless every component is finite and in `[0, 1]`. */
function assertUnitColour(c: Vec3, label: string): void {
  assertFiniteVec(c, label);
  if (![c.x, c.y, c.z].every((v) => v >= 0 && v <= 1)) {
    throw new RangeError(`${label} components must lie in [0, 1]`);
  }
}
