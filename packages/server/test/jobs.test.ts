import {
  Accumulator,
  bvhStress,
  cornell,
  renderTile,
  spheres,
  tilesFor,
  type Scene,
  type Settings,
} from "@raylab/core";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";

import { loadConfig, type ServerConfig } from "../src/config.js";
import { encodePng } from "../src/png.js";
import {
  JOB_RETENTION_MS,
  JobLimitError,
  JobManager,
  JobNotFoundError,
  JobRequestError,
  MAX_LISTENERS_PER_JOB,
  MAX_RETAINED_JOBS,
  parseJobRequest,
  type JobEvent,
  type JobLimits,
} from "../src/jobs.js";

/** Compiled worker; the tests run against `dist`, so `npm run build` must run first. */
const WORKER_URL = new URL("../dist/worker.js", import.meta.url);

/** Identifiers of the built-in scenes, which are the only scenes a request may name. */
const BUILTIN_IDS = ["cornell", "spheres", "bvh-stress"];

/** Limits small enough that the property tests reach both sides of each budget. */
const LIMITS: JobLimits = { maxPixels: 1000, maxSppTotal: 100 };

/** Valid request for an 8×6 image, three passes of one sample each, rendering the Cornell box. */
const REQUEST = {
  scene: "cornell",
  width: 8,
  height: 6,
  samplesPerPass: 1,
  passes: 3,
  maxDepth: 4,
  seed: 7,
};

/** Server configuration with two workers; tests override single fields. */
const BASE_CONFIG: ServerConfig = loadConfig({ RAYLAB_WORKERS: "2" });

function configWith(overrides: Partial<ServerConfig>): ServerConfig {
  return { ...BASE_CONFIG, ...overrides };
}

/** Request for `REQUEST` with some fields replaced. */
function requestWith(overrides: Record<string, unknown>): Record<string, unknown> {
  return { ...REQUEST, ...overrides };
}

/** Passes of the long request, enough to act on a job while it runs. */
const LONG_PASSES = 1024;

/** Request that keeps the job running long enough to act on it: 1024 passes of one sample. */
const LONG_REQUEST = requestWith({ passes: LONG_PASSES });

/** Eight-byte signature that starts every PNG file. */
const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const managers: JobManager[] = [];

/** Creates a manager that the `afterEach` hook closes, whatever the test does. */
function makeManager(overrides: Partial<ServerConfig> = {}, now?: () => number): JobManager {
  const manager = new JobManager({
    config: configWith(overrides),
    workerUrl: WORKER_URL,
    now,
  });
  managers.push(manager);
  return manager;
}

afterEach(async () => {
  await Promise.all(managers.splice(0).map((manager) => manager.close()));
});

/** Resolves with the events of a job up to and including the first one that matches. */
function untilEvent(
  manager: JobManager,
  id: string,
  match: (event: JobEvent) => boolean,
): Promise<JobEvent[]> {
  return new Promise((resolve) => {
    const events: JobEvent[] = [];
    const unsubscribe = manager.subscribe(id, (event) => {
      events.push(event);
      if (match(event)) {
        unsubscribe();
        resolve(events);
      }
    });
  });
}

type PassEvent = Extract<JobEvent, { type: "pass" }>;

const isPass = (event: JobEvent): boolean => event.type === "pass";
const isPassEvent = (event: JobEvent): event is PassEvent => event.type === "pass";
const isTerminal = (event: JobEvent): boolean => event.type !== "pass";

/** Returns the error thrown by `fn`, or fails the test if it returns normally. */
function thrownBy(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error("expected the function to throw");
}

/** PNG that the same render gives on the main thread, with 4×4 tiles and one accumulator. */
function expectedPng(scene: Scene, settings: Settings, passes: number): Uint8Array {
  const accumulator = new Accumulator(settings.width, settings.height, settings.samplesPerPass);
  for (let pass = 0; pass < passes; pass++) {
    for (const tile of tilesFor(settings.width, settings.height, 4)) {
      accumulator.add(tile, renderTile(scene, settings, tile, pass));
    }
  }
  return encodePng(settings.width, settings.height, accumulator.toRgba8(1));
}

/** Sleeps for `ms` milliseconds. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("JobManager", () => {
  it("emits one pass event per pass, then done", async () => {
    const manager = makeManager();
    const id = manager.create(REQUEST);
    const events = await untilEvent(manager, id, isTerminal);

    expect(events.map((event) => event.type)).toEqual(["pass", "pass", "pass", "done"]);
    const passes = events.filter(isPassEvent);
    expect(passes.map((event) => event.pass)).toEqual([0, 1, 2]);
    expect(passes.map((event) => event.spp)).toEqual([1, 2, 3]);
    expect(passes[0]?.noise).toBeNull();
    for (const event of passes.slice(1)) {
      expect(event.noise).toBeGreaterThanOrEqual(0);
    }
    expect(manager.get(id)).toMatchObject({ state: "done", completedPasses: 3, error: undefined });
  });

  it("produces the same PNG bytes for the same seed, and the same bytes as a main-thread render", async () => {
    const manager = makeManager({ maxJobs: 3 });
    const first = manager.create(REQUEST);
    const second = manager.create(REQUEST);
    const other = manager.create(requestWith({ seed: 8 }));
    await Promise.all([first, second, other].map((id) => untilEvent(manager, id, isTerminal)));

    const png = manager.get(first)?.png;
    expect(png).toEqual(expectedPng(cornell(), REQUEST, REQUEST.passes));
    expect(manager.get(second)?.png).toEqual(png);
    expect(manager.get(other)?.png).not.toEqual(png);
  });

  it("renders a valid PNG of the requested size, identical across pools", async () => {
    const first = makeManager();
    const firstId = first.create(REQUEST);
    await untilEvent(first, firstId, isTerminal);
    const second = makeManager();
    const secondId = second.create(REQUEST);
    await untilEvent(second, secondId, isTerminal);

    const png = first.get(firstId)?.png;
    expect(png?.subarray(0, PNG_SIGNATURE.length)).toEqual(PNG_SIGNATURE);
    const view = new DataView(png!.buffer, png!.byteOffset, png!.byteLength);
    expect(view.getUint32(16)).toBe(REQUEST.width);
    expect(view.getUint32(20)).toBe(REQUEST.height);
    expect(second.get(secondId)?.png).toEqual(png);
  });

  it("renders the spheres scene with the layout of the request seed", async () => {
    const manager = makeManager();
    const id = manager.create(requestWith({ scene: "spheres" }));
    await untilEvent(manager, id, isTerminal);

    expect(manager.get(id)?.png).toEqual(
      expectedPng(spheres(REQUEST.seed), REQUEST, REQUEST.passes),
    );
  });

  it("renders the BVH stress terrain", async () => {
    const manager = makeManager();
    const id = manager.create(requestWith({ scene: "bvh-stress", passes: 1 }));
    const events = await untilEvent(manager, id, isTerminal);

    expect(events.at(-1)).toEqual({ type: "done" });
    expect(manager.get(id)?.png).toEqual(
      expectedPng(bvhStress(), { ...REQUEST, passes: 1 }, 1),
    );
  });

  it("stops the next pass when cancelled and frees the pool for other jobs", async () => {
    const manager = makeManager();
    const id = manager.create(LONG_REQUEST);
    const finished = untilEvent(manager, id, isTerminal);
    await untilEvent(manager, id, isPass);

    expect(manager.cancel(id)).toBe(true);
    const events = await finished;
    const completed = events.filter(isPass).length;
    expect(events.at(-1)).toEqual({ type: "cancelled" });
    expect(completed).toBeGreaterThanOrEqual(1);
    expect(completed).toBeLessThan(LONG_PASSES);

    // Tiles already in flight may still finish, but no further pass may be reported.
    await sleep(100);
    expect(manager.get(id)).toMatchObject({ state: "cancelled", completedPasses: completed });
    expect(manager.cancel(id)).toBe(false);

    const next = manager.create(requestWith({ passes: 1 }));
    expect(await untilEvent(manager, next, isTerminal)).toEqual([
      expect.objectContaining({ type: "pass" }),
      { type: "done" },
    ]);
  });

  it("refuses a job beyond maxJobs until a running job ends", async () => {
    const manager = makeManager({ maxJobs: 1 });
    const running = manager.create(LONG_REQUEST);
    expect(() => manager.create(REQUEST)).toThrow(JobLimitError);

    manager.cancel(running);
    const next = manager.create(REQUEST);
    expect((await untilEvent(manager, next, isTerminal)).at(-1)).toEqual({ type: "done" });
  });

  it("ends a job that exceeds the time limit with an error", async () => {
    const manager = makeManager({ jobTimeoutMs: 1 });
    const id = manager.create(LONG_REQUEST);
    const events = await untilEvent(manager, id, isTerminal);

    expect(events.at(-1)).toEqual({
      type: "error",
      message: "job exceeded the time limit of 1 ms",
    });
    expect(manager.get(id)).toMatchObject({ state: "error", error: expect.any(String) });
  });

  it("rejects invalid requests with JobRequestError and creates no job", () => {
    const manager = makeManager({ maxJobs: 1 });
    expect(() => manager.create(requestWith({ width: 0 }))).toThrow(JobRequestError);
    expect(() => manager.create(requestWith({ scene: "missing" }))).toThrow(JobRequestError);
    expect(() => manager.create(null)).toThrow(JobRequestError);
    // Rejected requests do not occupy the single job slot.
    expect(() => manager.create(LONG_REQUEST)).not.toThrow();
  });

  it("delivers the final event to a listener that subscribes after the job finished", async () => {
    const manager = makeManager();
    const id = manager.create(LONG_REQUEST);
    manager.cancel(id);

    const received: JobEvent[] = [];
    manager.subscribe(id, (event) => received.push(event));
    await sleep(0);
    expect(received).toEqual([{ type: "cancelled" }]);
  });

  it("does not deliver to a late subscriber that unsubscribed before the microtask", async () => {
    const manager = makeManager();
    const id = manager.create(LONG_REQUEST);
    manager.cancel(id);

    let calls = 0;
    const unsubscribe = manager.subscribe(id, () => {
      calls += 1;
    });
    unsubscribe();
    await sleep(0);
    expect(calls).toBe(0);
  });

  it("caps the listeners of one job and frees a slot on unsubscribe", () => {
    const manager = makeManager();
    const id = manager.create(LONG_REQUEST);
    const unsubscribers = Array.from({ length: MAX_LISTENERS_PER_JOB }, () =>
      manager.subscribe(id, () => undefined),
    );
    expect(() => manager.subscribe(id, () => undefined)).toThrow(JobLimitError);

    unsubscribers[0]!();
    expect(() => manager.subscribe(id, () => undefined)).not.toThrow();
    manager.cancel(id);
  });

  it("drops a listener that throws without stopping the job", async () => {
    const manager = makeManager();
    const id = manager.create(REQUEST);
    let calls = 0;
    manager.subscribe(id, () => {
      calls += 1;
      throw new Error("broken listener");
    });

    const events = await untilEvent(manager, id, isTerminal);
    expect(calls).toBe(1);
    expect(events.at(-1)).toEqual({ type: "done" });
  });

  it("throws JobNotFoundError when subscribing to an unknown job", () => {
    const manager = makeManager();
    expect(() => manager.subscribe("00000000-0000-4000-8000-000000000000", () => undefined)).toThrow(
      JobNotFoundError,
    );
  });

  it("expires finished jobs after the retention period", async () => {
    let clock = 1_000;
    const manager = makeManager({}, () => clock);
    const id = manager.create(REQUEST);
    manager.cancel(id);

    clock += JOB_RETENTION_MS - 1;
    expect(manager.get(id)).toBeDefined();
    clock += 1;
    expect(manager.get(id)).toBeUndefined();
  });

  it("keeps at most MAX_RETAINED_JOBS finished jobs, dropping the oldest first", () => {
    const manager = makeManager();
    const ids: string[] = [];
    for (let i = 0; i <= MAX_RETAINED_JOBS; i++) {
      const id = manager.create(LONG_REQUEST);
      manager.cancel(id);
      ids.push(id);
    }

    expect(manager.get(ids[0]!)).toBeUndefined();
    for (const id of ids.slice(1)) {
      expect(manager.get(id)).toMatchObject({ state: "cancelled" });
    }
  });

  it("refuses new jobs after close, and close can be called again", async () => {
    const manager = makeManager();
    const id = manager.create(LONG_REQUEST);
    await manager.close();

    expect(() => manager.create(REQUEST)).toThrow("job manager is closed");
    expect(manager.get(id)).toBeUndefined();
    await manager.close();
  });
});

describe("parseJobRequest", () => {
  it("returns the fields of a valid request", () => {
    expect(parseJobRequest(REQUEST, LIMITS)).toEqual(REQUEST);
  });

  it("accepts the largest values that the render limits allow", () => {
    const parsed = parseJobRequest(
      { ...REQUEST, width: 1000, height: 1, seed: 0xffffffff, maxDepth: 256, passes: 100, samplesPerPass: 1 },
      LIMITS,
    );
    expect(parsed).toMatchObject({ width: 1000, seed: 0xffffffff, maxDepth: 256 });
  });

  it("accepts a pixel budget of exactly maxPixels and rejects one more", () => {
    expect(parseJobRequest({ ...REQUEST, width: 500, height: 2 }, LIMITS)).toMatchObject({
      width: 500,
      height: 2,
    });
    const error = thrownBy(() =>
      parseJobRequest({ ...REQUEST, width: 501, height: 2 }, LIMITS),
    );
    expect(error).toBeInstanceOf(JobRequestError);
    expect(error).toMatchObject({ code: "too-large", path: "$.width" });
  });

  it("accepts a sample budget of exactly maxSppTotal and rejects one more", () => {
    expect(
      parseJobRequest({ ...REQUEST, samplesPerPass: 10, passes: 10 }, LIMITS),
    ).toMatchObject({ samplesPerPass: 10, passes: 10 });
    const error = thrownBy(() =>
      parseJobRequest({ ...REQUEST, samplesPerPass: 10, passes: 11 }, LIMITS),
    );
    expect(error).toBeInstanceOf(JobRequestError);
    expect(error).toMatchObject({ code: "too-large", path: "$.passes" });
  });

  it.each([
    ["a missing field", { width: undefined }],
    ["a fractional width", { width: 1.5 }],
    ["a NaN height", { height: Number.NaN }],
    ["an infinite seed", { seed: Number.POSITIVE_INFINITY }],
    ["a numeric string", { width: "8" }],
    ["a negative seed", { seed: -1 }],
    ["a seed beyond 32 bits", { seed: 0x100000000 }],
    ["zero passes", { passes: 0 }],
    ["too many samples per pass", { samplesPerPass: 4097 }],
    ["maxDepth above 256", { maxDepth: 257 }],
    ["an unknown scene", { scene: "missing" }],
    ["a scene identifier in the wrong case", { scene: "Cornell" }],
    ["a scene id that is not a string", { scene: 3 }],
    ["an overlong scene id", { scene: "x".repeat(65) }],
    ["an extra field", { extra: true }],
  ])("rejects %s", (_name, overrides) => {
    expect(() => parseJobRequest({ ...REQUEST, ...overrides }, LIMITS)).toThrow(
      JobRequestError,
    );
  });

  it("rejects non-object bodies", () => {
    for (const value of [null, [], "request", 3, undefined]) {
      expect(() => parseJobRequest(value, LIMITS)).toThrow(JobRequestError);
    }
  });

  it("accepts every built-in scene identifier and nothing else", () => {
    for (const scene of BUILTIN_IDS) {
      expect(parseJobRequest({ ...REQUEST, scene }, LIMITS).scene).toBe(scene);
    }
    expect(() => parseJobRequest({ ...REQUEST, scene: "constructor" }, LIMITS)).toThrow(
      JobRequestError,
    );
  });

  it("accepts exactly the requests inside the ranges and budgets", () => {
    const candidates = fc.record({
      scene: fc.constantFrom("cornell", "spheres", "bvh-stress", "missing", ""),
      width: fc.integer({ min: -2, max: 5000 }),
      height: fc.integer({ min: -2, max: 5000 }),
      samplesPerPass: fc.integer({ min: -2, max: 5000 }),
      passes: fc.integer({ min: -2, max: 5000 }),
      maxDepth: fc.integer({ min: -2, max: 300 }),
      seed: fc.integer({ min: -2, max: 0x100000002 }),
    });
    fc.assert(
      fc.property(candidates, (candidate) => {
        const inRange =
          BUILTIN_IDS.includes(candidate.scene) &&
          inclusive(candidate.width, 1, 4096) &&
          inclusive(candidate.height, 1, 4096) &&
          inclusive(candidate.samplesPerPass, 1, 4096) &&
          inclusive(candidate.passes, 1, 4096) &&
          inclusive(candidate.maxDepth, 1, 256) &&
          inclusive(candidate.seed, 0, 0xffffffff);
        const withinBudget =
          candidate.width * candidate.height <= LIMITS.maxPixels &&
          candidate.samplesPerPass * candidate.passes <= LIMITS.maxSppTotal;
        expect(acceptedBy(candidate)).toBe(inRange && withinBudget);
      }),
      { numRuns: 300 },
    );
  });

  it("throws only JobRequestError for arbitrary JSON-like input", () => {
    fc.assert(
      fc.property(fc.anything(), (value) => {
        try {
          parseJobRequest(value, LIMITS);
        } catch (error) {
          expect(error).toBeInstanceOf(JobRequestError);
        }
      }),
      { numRuns: 300 },
    );
  });
});

/** Checks that `value` is an integer in `[min, max]`. */
function inclusive(value: number, min: number, max: number): boolean {
  return Number.isInteger(value) && value >= min && value <= max;
}

/** Whether `parseJobRequest` accepts `value`; any other error is rethrown. */
function acceptedBy(value: unknown): boolean {
  try {
    parseJobRequest(value, LIMITS);
    return true;
  } catch (error) {
    if (error instanceof JobRequestError) {
      return false;
    }
    throw error;
  }
}
