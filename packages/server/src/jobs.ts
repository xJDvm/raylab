import { randomUUID } from "node:crypto";

import {
  Accumulator,
  MAX_DEPTH,
  MAX_IMAGE_SIZE,
  MAX_PASSES,
  MAX_SAMPLES_PER_PASS,
  MAX_SEED,
  noiseEstimate,
  tilesFor,
  type SceneId,
  type Settings,
  type Tile,
} from "@raylab/core";

import type { ServerConfig } from "./config.js";
import { isBuiltinSceneId, type BuiltinSceneRef } from "./protocol.js";
import { encodePng } from "./png.js";
import { WorkerPool } from "./pool.js";

/** Edge of the square tiles that each pass is split into, in pixels. */
const TILE_SIZE = 32;

/** How long a finished job stays available, in milliseconds. */
export const JOB_RETENTION_MS = 10 * 60 * 1000;

/** Number of finished jobs kept; when there are more, the oldest created are dropped. */
export const MAX_RETAINED_JOBS = 16;

/** Number of event listeners that one job accepts at the same time. */
export const MAX_LISTENERS_PER_JOB = 8;

/** Exposure applied when the image is tone mapped for the PNG. */
const DISPLAY_EXPOSURE = 1;

/** Fields of a job request; any other field is rejected. */
const REQUEST_KEYS: ReadonlySet<string> = new Set([
  "scene",
  "width",
  "height",
  "samplesPerPass",
  "passes",
  "maxDepth",
  "seed",
]);

/** Limits of a job request that come from the server configuration. */
export type JobLimits = Pick<ServerConfig, "maxPixels" | "maxSppTotal">;

/** A validated request to render a scene. */
export interface JobRequest {
  /** Identifier of a built-in scene: `cornell`, `spheres` or `bvh-stress`. */
  readonly scene: SceneId;
  /** Image width in pixels, an integer in `[1, 4096]`. */
  readonly width: number;
  /** Image height in pixels, an integer in `[1, 4096]`. */
  readonly height: number;
  /** Samples per pixel in each pass, an integer in `[1, 4096]`. */
  readonly samplesPerPass: number;
  /** Number of passes, an integer in `[1, 4096]`. */
  readonly passes: number;
  /** Maximum number of surface vertices on a path, an integer in `[1, 256]`. */
  readonly maxDepth: number;
  /**
   * Seed of the random streams, an integer in `[0, 2³²)`. It also selects the
   * layout of the `spheres` scene.
   */
  readonly seed: number;
}

/** Lifecycle of a job. A job leaves `running` exactly once. */
export type JobState = "running" | "done" | "error" | "cancelled";

/** Event describing progress of a job. */
export type JobEvent =
  | {
      readonly type: "pass";
      /** Index of the pass that just completed, in `[0, passes)`. */
      readonly pass: number;
      /** Samples per pixel accumulated so far, over all completed passes. */
      readonly spp: number;
      /** RMS luminance change since the previous pass, or `null` after the first pass. */
      readonly noise: number | null;
      /** Wall-clock time spent on the pass, in milliseconds. */
      readonly ms: number;
    }
  | { readonly type: "done" }
  | { readonly type: "error"; readonly message: string }
  | { readonly type: "cancelled" };

/** Last event of a job: every job ends with exactly one of these. */
export type TerminalEvent = Exclude<JobEvent, { readonly type: "pass" }>;

/** Receives the events of one job. */
export type JobListener = (event: JobEvent) => void;

/** Read-only view of a job. */
export interface JobSnapshot {
  readonly id: string;
  readonly state: JobState;
  readonly request: JobRequest;
  /** Passes completed so far. */
  readonly completedPasses: number;
  /** Failure message when the job is in state `error`, otherwise `undefined`. */
  readonly error: string | undefined;
  /**
   * PNG of the latest completed pass, or `undefined` before the first pass.
   * The bytes are shared with the manager and must not be modified.
   */
  readonly png: Uint8Array | undefined;
}

/** Options of {@link JobManager}. */
export interface JobManagerOptions {
  /** Server configuration: pool size, job limits and timeout. */
  readonly config: ServerConfig;
  /** `file:` URL of the compiled worker module. */
  readonly workerUrl: URL;
  /** Clock in milliseconds; defaults to `Date.now`. Injected by tests. */
  readonly now?: (() => number) | undefined;
}

/** Error raised for a job request that fails validation. */
export class JobRequestError extends Error {
  /** JSON path of the offending value, such as `$.width`. */
  readonly path: string;
  /** `invalid` for malformed requests, `too-large` for requests over a configured limit. */
  readonly code: "invalid" | "too-large";

  /**
   * @param message what is wrong with the value.
   * @param path JSON path of the value, starting with `$`.
   * @param code kind of failure.
   */
  constructor(message: string, path: string, code: "invalid" | "too-large") {
    super(`${path}: ${message}`);
    this.name = "JobRequestError";
    this.path = path;
    this.code = code;
  }
}

/** Error raised when a job or listener cannot be accepted because a limit is reached. */
export class JobLimitError extends Error {
  /** @param message the limit that was reached. */
  constructor(message: string) {
    super(message);
    this.name = "JobLimitError";
  }
}

/** Error raised when no job has the requested identifier. */
export class JobNotFoundError extends Error {
  constructor() {
    super("no job has this identifier");
    this.name = "JobNotFoundError";
  }
}

/** Mutable state of one job, owned by the manager. */
interface RenderJob {
  readonly id: string;
  readonly request: JobRequest;
  readonly settings: Settings;
  readonly scene: BuiltinSceneRef;
  readonly tiles: readonly Tile[];
  state: JobState;
  completedPasses: number;
  png: Uint8Array | undefined;
  error: string | undefined;
  terminal: TerminalEvent | undefined;
  finishedAt: number | undefined;
  readonly listeners: Set<JobListener>;
  timer: ReturnType<typeof setTimeout> | undefined;
}

/**
 * Runs render jobs on a {@link WorkerPool} and reports their progress.
 *
 * Each job renders its passes in order. Within a pass, at most `workers` tiles
 * of the job are in flight at once, so cancelling or timing out a job leaves at
 * most that many tiles to finish before the pool is free for other jobs.
 *
 * Limits: at most `maxJobs` jobs run at once, a job that runs longer than
 * `jobTimeoutMs` fails, a job keeps at most one PNG (the latest pass), and
 * finished jobs are kept for {@link JOB_RETENTION_MS} and at most
 * {@link MAX_RETAINED_JOBS} of them.
 */
export class JobManager {
  readonly #config: ServerConfig;
  readonly #pool: WorkerPool;
  readonly #now: () => number;
  readonly #jobs = new Map<string, RenderJob>();
  readonly #executions = new Set<Promise<void>>();
  #closing: Promise<void> | undefined;

  /**
   * Creates a manager. No worker thread starts until the first job runs.
   *
   * @throws {RangeError} if `config.workers` is out of range for a pool.
   * @throws {TypeError} if `workerUrl` is not a `file:` URL.
   */
  constructor(options: JobManagerOptions) {
    this.#config = options.config;
    this.#pool = new WorkerPool(options.config.workers, options.workerUrl);
    this.#now = options.now ?? Date.now;
  }

  /**
   * Validates a request and starts rendering it.
   *
   * @param request the untrusted request body, validated by {@link parseJobRequest}.
   * @returns the identifier of the new job.
   * @throws {JobRequestError} if the request is invalid or exceeds a limit.
   * @throws {JobLimitError} if `maxJobs` jobs are already running.
   * @throws {Error} if the manager is closed.
   */
  create(request: unknown): string {
    this.#assertOpen();
    this.#prune();
    const parsed = parseJobRequest(request, this.#config);
    if (this.#runningCount() >= this.#config.maxJobs) {
      throw new JobLimitError(`at most ${this.#config.maxJobs} jobs may run at once`);
    }

    const settings: Settings = {
      width: parsed.width,
      height: parsed.height,
      samplesPerPass: parsed.samplesPerPass,
      passes: parsed.passes,
      maxDepth: parsed.maxDepth,
      seed: parsed.seed,
    };
    const job: RenderJob = {
      id: randomUUID(),
      request: parsed,
      settings,
      scene: sceneRefFor(parsed),
      tiles: tilesFor(settings.width, settings.height, TILE_SIZE),
      state: "running",
      completedPasses: 0,
      png: undefined,
      error: undefined,
      terminal: undefined,
      finishedAt: undefined,
      listeners: new Set(),
      timer: undefined,
    };
    job.timer = setTimeout(() => {
      this.#finish(job, {
        type: "error",
        message: `job exceeded the time limit of ${this.#config.jobTimeoutMs} ms`,
      });
    }, this.#config.jobTimeoutMs);
    this.#jobs.set(job.id, job);

    const execution = this.#execute(job);
    this.#executions.add(execution);
    void execution.then(() => {
      this.#executions.delete(execution);
    });
    return job.id;
  }

  /** Number of worker threads of the pool that are currently running. */
  get aliveWorkers(): number {
    return this.#pool.aliveWorkers;
  }

  /** Returns a snapshot of the job, or `undefined` if it is unknown or has expired. */
  get(id: string): JobSnapshot | undefined {
    this.#prune();
    const job = this.#jobs.get(id);
    if (job === undefined) {
      return undefined;
    }
    return {
      id: job.id,
      state: job.state,
      request: job.request,
      completedPasses: job.completedPasses,
      error: job.error,
      png: job.png,
    };
  }

  /**
   * Registers a listener for the events of a job. A running job calls the
   * listener for each pass and then once for its final event. A job that has
   * already finished calls the listener once, asynchronously, with that final
   * event.
   *
   * A listener that throws is unsubscribed, so it cannot stop the render.
   *
   * @returns a function that removes this subscription.
   * @throws {JobNotFoundError} if the job is unknown or has expired.
   * @throws {JobLimitError} if the job already has {@link MAX_LISTENERS_PER_JOB} listeners.
   */
  subscribe(id: string, listener: JobListener): () => void {
    this.#prune();
    const job = this.#jobs.get(id);
    if (job === undefined) {
      throw new JobNotFoundError();
    }
    const { terminal } = job;
    if (terminal !== undefined) {
      let active = true;
      queueMicrotask(() => {
        if (active) {
          deliver(listener, terminal);
        }
      });
      return () => {
        active = false;
      };
    }
    if (job.listeners.size >= MAX_LISTENERS_PER_JOB) {
      throw new JobLimitError(`a job accepts at most ${MAX_LISTENERS_PER_JOB} listeners`);
    }
    // A fresh wrapper per subscription, so that one function can subscribe twice.
    const entry: JobListener = (event) => {
      listener(event);
    };
    job.listeners.add(entry);
    return () => {
      job.listeners.delete(entry);
    };
  }

  /**
   * Cancels a running job. The next pass does not start, and the job's
   * listeners receive a `cancelled` event at once. Tiles already in flight are
   * discarded when they finish.
   *
   * @returns `true` if the job was running and is now cancelled; `false` if it
   *   is unknown, expired or already finished.
   */
  cancel(id: string): boolean {
    this.#prune();
    const job = this.#jobs.get(id);
    if (job === undefined || job.state !== "running") {
      return false;
    }
    this.#finish(job, { type: "cancelled" });
    return true;
  }

  /**
   * Cancels every running job, stops the worker pool and waits until no job
   * has tiles in flight. Calling it again returns the same promise.
   */
  close(): Promise<void> {
    this.#closing ??= this.#shutdown();
    return this.#closing;
  }

  /** Cancels all jobs, then waits for the pool and every job to drain. */
  async #shutdown(): Promise<void> {
    for (const job of [...this.#jobs.values()]) {
      this.#finish(job, { type: "cancelled" });
    }
    await this.#pool.close();
    await Promise.all([...this.#executions]);
    this.#jobs.clear();
  }

  /** Renders every pass of `job`, then finishes it unless it was already finished. */
  async #execute(job: RenderJob): Promise<void> {
    const { width, height, samplesPerPass, passes } = job.settings;
    const accumulator = new Accumulator(width, height, samplesPerPass);
    let previousMean: Float32Array | undefined;
    try {
      for (let pass = 0; pass < passes; pass++) {
        const started = this.#now();
        await this.#renderPass(job, accumulator, pass);
        if (job.state !== "running") {
          return;
        }
        const mean = accumulator.mean();
        const noise = previousMean === undefined ? null : noiseEstimate(previousMean, mean);
        previousMean = mean;
        job.completedPasses = pass + 1;
        job.png = encodePng(width, height, accumulator.toRgba8(DISPLAY_EXPOSURE));
        this.#broadcast(job, {
          type: "pass",
          pass,
          spp: samplesPerPass * (pass + 1),
          noise,
          ms: this.#now() - started,
        });
      }
      this.#finish(job, { type: "done" });
    } catch (error) {
      this.#finish(job, {
        type: "error",
        message: error instanceof Error ? error.message : "render failed",
      });
    }
  }

  /**
   * Renders the tiles of one pass with at most `workers` tiles in flight. Stops
   * handing out tiles once the job is no longer running. Resolves only after
   * every tile that was handed out has settled, and rejects with the first
   * failure.
   */
  async #renderPass(job: RenderJob, accumulator: Accumulator, pass: number): Promise<void> {
    let next = 0;
    const runner = async (): Promise<void> => {
      while (job.state === "running" && next < job.tiles.length) {
        const tile = job.tiles[next]!;
        next += 1;
        const data = await this.#pool.run({
          jobId: job.id,
          scene: job.scene,
          settings: job.settings,
          tile,
          pass,
        });
        if (job.state === "running") {
          accumulator.add(tile, data);
        }
      }
    };
    const runners = Array.from({ length: Math.min(this.#config.workers, job.tiles.length) }, () =>
      runner(),
    );
    const results = await Promise.allSettled(runners);
    const failure = results.find((result) => result.status === "rejected");
    if (failure !== undefined) {
      const { reason } = failure;
      throw reason instanceof Error ? reason : new Error("render failed");
    }
  }

  /**
   * Moves a running job to a terminal state, stops its timer, releases its
   * listeners and notifies them. Does nothing if the job already finished.
   */
  #finish(job: RenderJob, event: TerminalEvent): void {
    if (job.state !== "running") {
      return;
    }
    job.state = event.type;
    job.error = event.type === "error" ? event.message : undefined;
    job.terminal = event;
    job.finishedAt = this.#now();
    clearTimeout(job.timer);
    job.timer = undefined;
    this.#broadcast(job, event);
    job.listeners.clear();
    this.#prune();
  }

  /** Sends `event` to every listener of `job`, removing those that throw. */
  #broadcast(job: RenderJob, event: JobEvent): void {
    for (const listener of [...job.listeners]) {
      if (!deliver(listener, event)) {
        job.listeners.delete(listener);
      }
    }
  }

  /** Drops expired finished jobs, then the oldest finished jobs beyond {@link MAX_RETAINED_JOBS}. */
  #prune(): void {
    const now = this.#now();
    const finished: [string, RenderJob][] = [];
    for (const [id, job] of this.#jobs) {
      if (job.finishedAt === undefined) {
        continue;
      }
      if (now - job.finishedAt >= JOB_RETENTION_MS) {
        this.#jobs.delete(id);
      } else {
        finished.push([id, job]);
      }
    }
    for (const [id] of finished.slice(0, Math.max(0, finished.length - MAX_RETAINED_JOBS))) {
      this.#jobs.delete(id);
    }
  }

  /** Number of jobs in state `running`. */
  #runningCount(): number {
    let count = 0;
    for (const job of this.#jobs.values()) {
      if (job.state === "running") {
        count += 1;
      }
    }
    return count;
  }

  #assertOpen(): void {
    if (this.#closing !== undefined) {
      throw new Error("job manager is closed");
    }
  }
}

/** Built-in scene reference that renders the scene named by a validated request. */
function sceneRefFor(request: JobRequest): BuiltinSceneRef {
  return request.scene === "spheres"
    ? { builtin: "spheres", seed: request.seed }
    : { builtin: request.scene };
}

/** Calls `listener` with `event`, returning `false` if the listener threw. */
function deliver(listener: JobListener, event: JobEvent): boolean {
  try {
    listener(event);
    return true;
  } catch {
    return false;
  }
}

/** Object with string keys, as produced by `JSON.parse`. */
type JsonRecord = { readonly [key: string]: unknown };

/** Checks that `value` is a non-array object. */
function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Reads `obj[key]`, requiring a safe integer in `[min, max]`. */
function integerField(obj: JsonRecord, key: string, min: number, max: number): number {
  const value = obj[key];
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new JobRequestError(
      `must be an integer in [${min}, ${max}]`,
      `$.${key}`,
      "invalid",
    );
  }
  return value;
}

/**
 * Validates an untrusted job request and returns it typed.
 *
 * Every field is required and no other field is accepted. `scene` must name a
 * built-in scene. Integers are checked against the render limits of
 * `@raylab/core`. Two limits come from the server configuration:
 * `width · height` must not exceed `maxPixels`, and `samplesPerPass · passes`
 * must not exceed `maxSppTotal`.
 *
 * @param value the parsed JSON body of the request.
 * @param limits the configured `maxPixels` and `maxSppTotal`.
 * @returns the validated request.
 * @throws {JobRequestError} for every rejected request, and for no other error.
 */
export function parseJobRequest(value: unknown, limits: JobLimits): JobRequest {
  if (!isRecord(value)) {
    throw new JobRequestError("must be a JSON object", "$", "invalid");
  }
  for (const key of Object.keys(value)) {
    if (!REQUEST_KEYS.has(key)) {
      throw new JobRequestError("is not a known field", "$", "invalid");
    }
  }
  const scene = value.scene;
  if (!isBuiltinSceneId(scene)) {
    throw new JobRequestError("must be the identifier of a built-in scene", "$.scene", "invalid");
  }

  const width = integerField(value, "width", 1, MAX_IMAGE_SIZE);
  const height = integerField(value, "height", 1, MAX_IMAGE_SIZE);
  const samplesPerPass = integerField(value, "samplesPerPass", 1, MAX_SAMPLES_PER_PASS);
  const passes = integerField(value, "passes", 1, MAX_PASSES);
  const maxDepth = integerField(value, "maxDepth", 1, MAX_DEPTH);
  const seed = integerField(value, "seed", 0, MAX_SEED);

  if (width * height > limits.maxPixels) {
    throw new JobRequestError(
      `width · height must not exceed ${limits.maxPixels} pixels`,
      "$.width",
      "too-large",
    );
  }
  if (samplesPerPass * passes > limits.maxSppTotal) {
    throw new JobRequestError(
      `samplesPerPass · passes must not exceed ${limits.maxSppTotal}`,
      "$.passes",
      "too-large",
    );
  }
  return { scene, width, height, samplesPerPass, passes, maxDepth, seed };
}
