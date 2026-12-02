import {
  MAX_DEPTH,
  MAX_IMAGE_SIZE,
  MAX_PASSES,
  MAX_SAMPLES_PER_PASS,
  MAX_SEED,
  type SceneId,
  type Settings,
  type Tile,
} from "@raylab/core";

/** Largest tile side accepted in a message, in pixels. Bounds the size of each reply. */
export const MAX_TILE_SIDE = 256;

/** Longest accepted job identifier, in characters. */
export const MAX_JOB_ID_LENGTH = 64;

/** Longest error message accepted from a worker, in characters. */
export const MAX_ERROR_LENGTH = 512;

const JOB_ID_PATTERN = /^[A-Za-z0-9-]+$/;

/** Identifiers of the scenes built into `@raylab/core`, the only scenes a request may name. */
export const BUILTIN_SCENE_IDS: readonly SceneId[] = ["cornell", "spheres", "bvh-stress"];

/** Seed used by the `spheres` scene when a reference does not give one. */
export const DEFAULT_SPHERES_SEED = 0;

const BUILTIN_ID_SET: ReadonlySet<unknown> = new Set<unknown>(BUILTIN_SCENE_IDS);

/**
 * Reference to a scene built into `@raylab/core`. `seed` is accepted only for
 * `spheres`, where it selects the layout (default {@link DEFAULT_SPHERES_SEED}).
 */
export interface BuiltinSceneRef {
  readonly builtin: SceneId;
  readonly seed?: number | undefined;
}

/** A request to render one tile of one pass of a scene. */
export interface RenderTask {
  /**
   * Identifier of the job that owns the scene. Within one pool, the same
   * identifier must always be used for the same scene: workers cache the
   * built or parsed scene under this key.
   */
  readonly jobId: string;
  /**
   * Scene to render: either a built-in reference {@link BuiltinSceneRef}, or a
   * scene in the JSON form accepted by `parseScene`. Must be structured-clonable.
   */
  readonly scene: unknown;
  /** Render parameters shared by all tiles of the job. */
  readonly settings: Settings;
  /** Tile to render, inside the image and at most {@link MAX_TILE_SIDE} pixels a side. */
  readonly tile: Tile;
  /** Pass index, in `[0, settings.passes)`. */
  readonly pass: number;
}

/** A task as sent to a worker: the render task plus the number of earlier failed attempts. */
export interface WireTask extends RenderTask {
  /** `0` for the first attempt, `1` for the single retry after a worker failure. */
  readonly attempt: number;
}

/** Successful reply: the linear RGB sums of the rendered tile. */
export interface TileReply {
  readonly type: "tile";
  readonly jobId: string;
  readonly pass: number;
  readonly tile: Tile;
  /** `tile.w · tile.h · 3` values in row-major order. */
  readonly data: Float32Array;
}

/** Failed reply: the render threw an error that is not caused by the worker failing. */
export interface ErrorReply {
  readonly type: "error";
  readonly message: string;
}

/** Any reply a worker may send. */
export type WorkerReply = TileReply | ErrorReply;

/** Object with string keys, as produced by structured cloning. */
type JsonRecord = { readonly [key: string]: unknown };

/** Checks that `value` is a non-array object. */
function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Checks that `value` is a safe integer in `[min, max]`. */
function isIntegerIn(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
}

/** Checks that `value` names a built-in scene. */
export function isBuiltinSceneId(value: unknown): value is SceneId {
  return BUILTIN_ID_SET.has(value);
}

/**
 * Explains why `value` is not a valid built-in scene reference, or returns
 * `undefined` when it is valid. Only the keys `builtin` and `seed` are allowed;
 * `seed` is allowed only for `spheres` and must be an integer in `[0, 2³²)`.
 */
export function builtinRefError(value: unknown): string | undefined {
  if (!isRecord(value)) {
    return "must be a JSON object";
  }
  for (const key of Object.keys(value)) {
    if (key !== "builtin" && key !== "seed") {
      return `${key} is not a known field`;
    }
  }
  const { builtin, seed } = value;
  if (!isBuiltinSceneId(builtin)) {
    return `builtin must be one of ${BUILTIN_SCENE_IDS.join(", ")}`;
  }
  if (seed === undefined) {
    return undefined;
  }
  if (builtin !== "spheres") {
    return "seed applies only to the spheres scene";
  }
  if (!isIntegerIn(seed, 0, MAX_SEED)) {
    return `seed must be an integer in [0, ${MAX_SEED}]`;
  }
  return undefined;
}

/** Checks that `value` is a valid built-in scene reference, see {@link builtinRefError}. */
export function isBuiltinRef(value: unknown): value is BuiltinSceneRef {
  return isRecord(value) && "builtin" in value && builtinRefError(value) === undefined;
}

/** Checks that `value` is a job identifier of 1 to {@link MAX_JOB_ID_LENGTH} safe characters. */
export function isJobId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= MAX_JOB_ID_LENGTH &&
    JOB_ID_PATTERN.test(value)
  );
}

/** Checks every field of `value` against the ranges that `renderTile` accepts. */
export function isSettings(value: unknown): value is Settings {
  if (!isRecord(value)) {
    return false;
  }
  return (
    isIntegerIn(value.width, 1, MAX_IMAGE_SIZE) &&
    isIntegerIn(value.height, 1, MAX_IMAGE_SIZE) &&
    isIntegerIn(value.samplesPerPass, 1, MAX_SAMPLES_PER_PASS) &&
    isIntegerIn(value.passes, 1, MAX_PASSES) &&
    isIntegerIn(value.maxDepth, 1, MAX_DEPTH) &&
    isIntegerIn(value.seed, 0, MAX_SEED)
  );
}

/**
 * Checks that `value` is a tile lying inside the image described by `settings`,
 * at most {@link MAX_TILE_SIDE} pixels a side.
 */
export function isTile(value: unknown, settings: Settings): value is Tile {
  if (!isRecord(value)) {
    return false;
  }
  const { x0, y0, w, h } = value;
  return (
    isIntegerIn(x0, 0, settings.width - 1) &&
    isIntegerIn(y0, 0, settings.height - 1) &&
    isIntegerIn(w, 1, Math.min(MAX_TILE_SIDE, settings.width - x0)) &&
    isIntegerIn(h, 1, Math.min(MAX_TILE_SIDE, settings.height - y0))
  );
}

/** Checks that `value` is a pass index of the job described by `settings`. */
export function isPass(value: unknown, settings: Settings): value is number {
  return isIntegerIn(value, 0, settings.passes - 1);
}

/**
 * Checks that `scene` is either a valid built-in reference or a value to be
 * parsed as JSON. A JSON scene is not inspected here; the worker validates it
 * with `parseScene`.
 */
function isSceneField(scene: unknown): boolean {
  if (scene === undefined) {
    return false;
  }
  return !(isRecord(scene) && "builtin" in scene) || isBuiltinRef(scene);
}

/**
 * Checks that `value` is a well-formed render task. A JSON scene is not
 * inspected here; a built-in reference is checked by {@link builtinRefError}.
 */
export function isRenderTask(value: unknown): value is RenderTask {
  if (!isRecord(value)) {
    return false;
  }
  const { jobId, settings, tile, pass, scene } = value;
  return (
    isJobId(jobId) &&
    isSettings(settings) &&
    isTile(tile, settings) &&
    isPass(pass, settings) &&
    isSceneField(scene)
  );
}

/** Checks that `value` is a render task with a valid attempt number, as sent to a worker. */
export function isWireTask(value: unknown): value is WireTask {
  return isRenderTask(value) && isRecord(value) && isIntegerIn(value.attempt, 0, 1);
}

/**
 * Checks that `value` is the successful reply to `task`: same job, pass and
 * tile, and a `Float32Array` with exactly `tile.w · tile.h · 3` values.
 */
export function isTileReply(value: unknown, task: RenderTask): value is TileReply {
  if (!isRecord(value) || value.type !== "tile") {
    return false;
  }
  const { jobId, pass, tile, data } = value;
  const expected = task.tile;
  return (
    jobId === task.jobId &&
    pass === task.pass &&
    isRecord(tile) &&
    tile.x0 === expected.x0 &&
    tile.y0 === expected.y0 &&
    tile.w === expected.w &&
    tile.h === expected.h &&
    data instanceof Float32Array &&
    data.length === expected.w * expected.h * 3
  );
}

/** Checks that `value` is an error reply with a message of bounded length. */
export function isErrorReply(value: unknown): value is ErrorReply {
  return (
    isRecord(value) &&
    value.type === "error" &&
    typeof value.message === "string" &&
    value.message.length >= 1 &&
    value.message.length <= MAX_ERROR_LENGTH
  );
}
