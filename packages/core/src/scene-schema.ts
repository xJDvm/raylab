import { Camera, type CameraOptions } from "./camera.js";
import {
  emissive,
  glass,
  lambertian,
  MAX_IOR,
  metal,
  MIN_IOR,
  type Material,
} from "./material.js";
import { buildScene, type Scene } from "./scene.js";
import { Plane, Sphere, Triangle } from "./shapes.js";
import { Vec3 } from "./vec3.js";

/** Largest number of spheres, triangles and planes in one scene. */
const MAX_PRIMITIVES = 10_000;

/** Largest number of entries in the material table. */
const MAX_MATERIALS = 64;

/** Largest number of emissive spheres and triangles, the lights next-event estimation samples. */
const MAX_LIGHTS = 256;

/** Largest radiance per colour channel, for emitters and for the background. */
const MAX_RADIANCE = 1000;

/** Largest absolute value of a coordinate. Keeps every squared length finite. */
const MAX_COORD = 1e6;

/** Smallest sphere radius; smaller spheres are numerically meaningless. */
const MIN_RADIUS = 1e-6;

/** Smallest length of a plane normal before normalisation. */
const MIN_NORMAL_LENGTH = 1e-6;

/** Smallest length of the cross product of a triangle's edges, i.e. twice its area. */
const MIN_TRIANGLE_CROSS = 1e-12;

/** Error raised by {@link parseScene} for every invalid scene description. */
export class SceneError extends Error {
  /** JSON path of the offending value, such as `$.materials[2].albedo`. */
  readonly path: string;

  /**
   * @param message What is wrong with the value.
   * @param path JSON path of the value, starting with `$` for the root.
   */
  constructor(message: string, path: string) {
    super(`${path}: ${message}`);
    this.name = "SceneError";
    this.path = path;
  }
}

/** Object with string keys, as produced by `JSON.parse`. */
type JsonObject = Record<string, unknown>;

/** Running totals shared by the parsers of primitives, enforcing the scene limits. */
interface Budget {
  /** Spheres, triangles and planes accepted so far. */
  primitives: number;
  /** Emissive spheres and triangles accepted so far. */
  lights: number;
}

/**
 * Parses and validates a scene description, returning a built {@link Scene}.
 *
 * The description is a JSON object with these keys:
 * - `camera` (required): `{from, at, up, vfovDeg, aspect, aperture?, focusDist?}`
 *   with `vfovDeg ∈ [1, 170]`, `aspect ∈ [0.01, 100]`, `aperture ∈ [0, 100]`.
 * - `materials` (required, at most 64): `{kind:"lambert", albedo}`,
 *   `{kind:"metal", albedo, fuzz}`, `{kind:"glass", ior}` or
 *   `{kind:"emissive", radiance}`. Albedo components and fuzz lie in `[0, 1]`,
 *   `ior ∈ [1, 3]`, radiance components in `[0, 1000]`.
 * - `background?`: colour in `[0, 1000]`, black by default.
 * - `spheres?`: `{center, radius, material}`; `radius ∈ [1e-6, 1e6]`.
 * - `triangles?`: `{a, b, c, material}`; the vertices must not be collinear.
 * - `planes?`: `{point, normal, material}`; planes cannot be emissive.
 *
 * Vectors are arrays of three finite numbers with magnitude at most `1e6`.
 * Spheres, triangles and planes together number at most 10 000, and at most
 * 256 of the spheres and triangles may be emissive. Unknown keys are rejected.
 *
 * @throws {SceneError} for every invalid input. The message begins with the JSON
 *   path of the offending value. No other error type is thrown.
 */
export function parseScene(json: unknown): Scene {
  const root = asObject(json, "$");
  checkKeys(root, "$", ["background", "camera", "materials", "spheres", "triangles", "planes"]);

  const materials = arrayOf(required(root, "$", "materials"), "$.materials", MAX_MATERIALS).map(
    (value, i) => parseMaterial(value, `$.materials[${i}]`),
  );
  const background = optionalColour(root, "$", "background");
  const camera = parseCamera(required(root, "$", "camera"), "$.camera");

  const budget: Budget = { primitives: 0, lights: 0 };
  const primitives: (Sphere | Triangle)[] = [];
  optionalArray(root, "spheres").forEach((value, i) => {
    primitives.push(parseSphere(value, `$.spheres[${i}]`, materials, budget));
  });
  optionalArray(root, "triangles").forEach((value, i) => {
    primitives.push(parseTriangle(value, `$.triangles[${i}]`, materials, budget));
  });
  const planes = optionalArray(root, "planes").map((value, i) =>
    parsePlane(value, `$.planes[${i}]`, materials, budget),
  );

  return construct("$", () =>
    buildScene({ primitives, planes, materials, background, camera }),
  );
}

/** Parses one entry of the material table. */
function parseMaterial(value: unknown, path: string): Material {
  const obj = asObject(value, path);
  const kind = required(obj, path, "kind");
  switch (kind) {
    case "lambert":
      checkKeys(obj, path, ["kind", "albedo"]);
      return lambertian(colour(required(obj, path, "albedo"), `${path}.albedo`, 1));
    case "metal":
      checkKeys(obj, path, ["kind", "albedo", "fuzz"]);
      return metal(
        colour(required(obj, path, "albedo"), `${path}.albedo`, 1),
        numberIn(required(obj, path, "fuzz"), `${path}.fuzz`, 0, 1),
      );
    case "glass":
      checkKeys(obj, path, ["kind", "ior"]);
      return glass(numberIn(required(obj, path, "ior"), `${path}.ior`, MIN_IOR, MAX_IOR));
    case "emissive":
      checkKeys(obj, path, ["kind", "radiance"]);
      return emissive(colour(required(obj, path, "radiance"), `${path}.radiance`, MAX_RADIANCE));
    default:
      throw new SceneError(
        'kind must be "lambert", "metal", "glass" or "emissive"',
        `${path}.kind`,
      );
  }
}

/** Parses a sphere and charges it against the budget. */
function parseSphere(value: unknown, path: string, materials: readonly Material[], budget: Budget): Sphere {
  const obj = asObject(value, path);
  checkKeys(obj, path, ["center", "radius", "material"]);
  const center = coordinates(required(obj, path, "center"), `${path}.center`);
  const radius = numberIn(required(obj, path, "radius"), `${path}.radius`, MIN_RADIUS, MAX_COORD);
  const materialId = materialIndex(obj, path, materials);
  chargePrimitive(path, budget);
  if (isEmitter(materials, materialId)) {
    chargeLight(path, budget);
  }
  return new Sphere(center, radius, materialId);
}

/** Parses a triangle, rejecting collinear vertices, and charges it against the budget. */
function parseTriangle(
  value: unknown,
  path: string,
  materials: readonly Material[],
  budget: Budget,
): Triangle {
  const obj = asObject(value, path);
  checkKeys(obj, path, ["a", "b", "c", "material"]);
  const a = coordinates(required(obj, path, "a"), `${path}.a`);
  const b = coordinates(required(obj, path, "b"), `${path}.b`);
  const c = coordinates(required(obj, path, "c"), `${path}.c`);
  const materialId = materialIndex(obj, path, materials);
  const cross = b.sub(a).cross(c.sub(a)).length();
  if (!(cross > MIN_TRIANGLE_CROSS)) {
    throw new SceneError("triangle vertices must not be collinear", path);
  }
  chargePrimitive(path, budget);
  if (isEmitter(materials, materialId)) {
    chargeLight(path, budget);
  }
  return new Triangle(a, b, c, materialId);
}

/** Parses an infinite plane, which cannot be emissive, and charges it against the budget. */
function parsePlane(value: unknown, path: string, materials: readonly Material[], budget: Budget): Plane {
  const obj = asObject(value, path);
  checkKeys(obj, path, ["point", "normal", "material"]);
  const point = coordinates(required(obj, path, "point"), `${path}.point`);
  const normal = coordinates(required(obj, path, "normal"), `${path}.normal`);
  if (!(normal.length() >= MIN_NORMAL_LENGTH)) {
    throw new SceneError("plane normal must not be zero", `${path}.normal`);
  }
  const materialId = materialIndex(obj, path, materials);
  if (isEmitter(materials, materialId)) {
    throw new SceneError("planes cannot be emissive", `${path}.material`);
  }
  chargePrimitive(path, budget);
  return new Plane(point, normal, materialId);
}

/** Parses the camera and converts the constructor's own checks into a {@link SceneError}. */
function parseCamera(value: unknown, path: string): Camera {
  const obj = asObject(value, path);
  checkKeys(obj, path, ["from", "at", "up", "vfovDeg", "aspect", "aperture", "focusDist"]);
  const aperture = optional(obj, "aperture");
  const focusDist = optional(obj, "focusDist");
  const options: CameraOptions = {
    from: coordinates(required(obj, path, "from"), `${path}.from`),
    at: coordinates(required(obj, path, "at"), `${path}.at`),
    up: coordinates(required(obj, path, "up"), `${path}.up`),
    vfovDeg: numberIn(required(obj, path, "vfovDeg"), `${path}.vfovDeg`, 1, 170),
    aspect: numberIn(required(obj, path, "aspect"), `${path}.aspect`, 0.01, 100),
    aperture: aperture === undefined ? 0 : numberIn(aperture, `${path}.aperture`, 0, 100),
    ...(focusDist === undefined
      ? {}
      : { focusDist: numberIn(focusDist, `${path}.focusDist`, 1e-3, MAX_COORD) }),
  };
  return construct(path, () => new Camera(options));
}

/** Records one more primitive, failing once the scene holds more than the limit. */
function chargePrimitive(path: string, budget: Budget): void {
  budget.primitives += 1;
  if (budget.primitives > MAX_PRIMITIVES) {
    throw new SceneError(`scene has more than ${MAX_PRIMITIVES} primitives`, path);
  }
}

/** Records one more emissive shape, failing once the scene holds more than the limit. */
function chargeLight(path: string, budget: Budget): void {
  budget.lights += 1;
  if (budget.lights > MAX_LIGHTS) {
    throw new SceneError(`scene has more than ${MAX_LIGHTS} emissive shapes`, path);
  }
}

/** Reads and checks the `material` key of a primitive as an index into the table. */
function materialIndex(obj: JsonObject, path: string, materials: readonly Material[]): number {
  const value = required(obj, path, "material");
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value >= materials.length) {
    throw new SceneError(
      `expected a material index into the materials array (length ${materials.length})`,
      `${path}.material`,
    );
  }
  return value;
}

/** True when the material at `materialId` is emissive. */
function isEmitter(materials: readonly Material[], materialId: number): boolean {
  return materials[materialId]?.kind === "emissive";
}

/**
 * Runs a constructor from the core library. Any error it throws becomes a
 * {@link SceneError} at `path`, so that callers only ever see `SceneError`.
 */
function construct<T>(path: string, build: () => T): T {
  try {
    return build();
  } catch (error) {
    if (error instanceof SceneError) {
      throw error;
    }
    throw new SceneError(error instanceof Error ? error.message : "invalid value", path);
  }
}

/** @throws {SceneError} unless `value` is a plain JSON object. */
function asObject(value: unknown, path: string): JsonObject {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new SceneError("expected an object", path);
  }
  return value as JsonObject;
}

/** @throws {SceneError} if `obj` has a key outside `allowed`. */
function checkKeys(obj: JsonObject, path: string, allowed: readonly string[]): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) {
      throw new SceneError(`unknown key "${key}"`, `${path}.${key}`);
    }
  }
}

/** Value of `key` in `obj`, read only from own properties. */
function optional(obj: JsonObject, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

/** Value of the required `key` in `obj`. @throws {SceneError} if it is missing. */
function required(obj: JsonObject, path: string, key: string): unknown {
  if (!Object.hasOwn(obj, key)) {
    throw new SceneError(`missing key "${key}"`, path);
  }
  return obj[key];
}

/** Items of the optional top-level array `key`, or an empty list when it is absent. */
function optionalArray(root: JsonObject, key: string): readonly unknown[] {
  const value = optional(root, key);
  return value === undefined ? [] : arrayOf(value, `$.${key}`, Infinity);
}

/** @throws {SceneError} unless `value` is an array of at most `max` items. */
function arrayOf(value: unknown, path: string, max: number): readonly unknown[] {
  if (!Array.isArray(value)) {
    throw new SceneError("expected an array", path);
  }
  if (value.length > max) {
    throw new SceneError(`expected at most ${max} items`, path);
  }
  return value;
}

/** A finite number in the closed interval `[min, max]`. @throws {SceneError} otherwise. */
function numberIn(value: unknown, path: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new SceneError("expected a finite number", path);
  }
  if (value < min || value > max) {
    throw new SceneError(`expected a number in [${min}, ${max}]`, path);
  }
  return value;
}

/** Three finite numbers, each with magnitude at most {@link MAX_COORD}. */
function coordinates(value: unknown, path: string): Vec3 {
  return vec3(value, path, -MAX_COORD, MAX_COORD);
}

/** A colour whose three components lie in `[0, max]`. */
function colour(value: unknown, path: string, max: number): Vec3 {
  return vec3(value, path, 0, max);
}

/** The optional top-level `background` colour, black when absent. */
function optionalColour(root: JsonObject, path: string, key: string): Vec3 {
  const value = optional(root, key);
  return value === undefined ? new Vec3(0, 0, 0) : colour(value, `${path}.${key}`, MAX_RADIANCE);
}

/** An array of exactly three finite numbers, each in `[min, max]`. */
function vec3(value: unknown, path: string, min: number, max: number): Vec3 {
  if (!Array.isArray(value) || value.length !== 3) {
    throw new SceneError("expected an array of three numbers", path);
  }
  const parts: readonly unknown[] = value;
  return new Vec3(
    numberIn(parts[0], `${path}[0]`, min, max),
    numberIn(parts[1], `${path}[1]`, min, max),
    numberIn(parts[2], `${path}[2]`, min, max),
  );
}
