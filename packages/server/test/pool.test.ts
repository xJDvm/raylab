import {
  cornell,
  parseScene,
  renderTile,
  tilesFor,
  type Settings,
  type Tile,
} from "@raylab/core";
import { once } from "node:events";
import { Worker } from "node:worker_threads";
import { afterEach, describe, expect, it, vi } from "vitest";

import { isErrorReply, isTileReply } from "../src/protocol.js";
import { WorkerPool, type RenderTask } from "../src/pool.js";

/** Compiled worker; the tests run against `dist`, so `npm run build` must run first. */
const WORKER_URL = new URL("../dist/worker.js", import.meta.url);
const CRASH_WORKER_URL = new URL("./fixtures/crash-worker.mjs", import.meta.url);
const BOGUS_WORKER_URL = new URL("./fixtures/bogus-worker.mjs", import.meta.url);

/** Scene in the JSON form accepted by `parseScene`: three spheres, a plane and a light. */
const SCENE = {
  camera: { from: [0, 0, 3], at: [0, 0, 0], up: [0, 1, 0], vfovDeg: 40, aspect: 4 / 3 },
  materials: [
    { kind: "lambert", albedo: [0.7, 0.7, 0.7] },
    { kind: "emissive", radiance: [6, 6, 6] },
    { kind: "metal", albedo: [0.9, 0.8, 0.6], fuzz: 0.1 },
    { kind: "glass", ior: 1.5 },
  ],
  background: [0.1, 0.1, 0.1],
  spheres: [
    { center: [0, 0, 0], radius: 0.8, material: 0 },
    { center: [-1, 0, 0.5], radius: 0.4, material: 2 },
    { center: [1, 0, 0.5], radius: 0.4, material: 3 },
    { center: [0, 2.2, 0], radius: 0.5, material: 1 },
  ],
  planes: [{ point: [0, -1, 0], normal: [0, 1, 0], material: 0 }],
};

/** Tiny image: 8×6 pixels, split into four 4×4 tiles (the bottom ones are 4×2). */
const SETTINGS: Settings = {
  width: 8,
  height: 6,
  samplesPerPass: 1,
  passes: 2,
  maxDepth: 4,
  seed: 7,
};

const TILES = tilesFor(SETTINGS.width, SETTINGS.height, 4);

/** Every (tile, pass) task of the tiny render, in the order the scheduler would submit them. */
function allTasks(jobId: string): RenderTask[] {
  const tasks: RenderTask[] = [];
  for (let pass = 0; pass < SETTINGS.passes; pass++) {
    for (const tile of TILES) {
      tasks.push({ jobId, scene: SCENE, settings: SETTINGS, tile, pass });
    }
  }
  return tasks;
}

/** Expected output: the same tile rendered on the main thread. */
function expected(tile: Tile, pass: number): Float32Array {
  return renderTile(parseScene(SCENE), SETTINGS, tile, pass);
}

/** Compares two arrays by their bytes, so that even the sign of zero or NaN payloads must match. */
function sameBits(a: Float32Array, b: Float32Array): boolean {
  return Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(
    Buffer.from(b.buffer, b.byteOffset, b.byteLength),
  );
}

const pools: WorkerPool[] = [];

/** Creates a pool that the `afterEach` hook closes, whatever the test does. */
function makePool(size: number, url: URL = WORKER_URL): WorkerPool {
  const pool = new WorkerPool(size, url);
  pools.push(pool);
  return pool;
}

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(pools.splice(0).map((pool) => pool.close()));
});

describe("WorkerPool", () => {
  it("matches renderTile bit for bit on two workers", async () => {
    const pool = makePool(2);
    const tasks = allTasks("job-a");

    const results = await Promise.all(tasks.map((task) => pool.run(task)));

    expect(pool.aliveWorkers).toBe(2);
    tasks.forEach((task, i) => {
      const result = results[i];
      expect(result).toBeInstanceOf(Float32Array);
      expect(sameBits(result as Float32Array, expected(task.tile, task.pass))).toBe(true);
    });
  });

  it("replaces a worker that crashes once and renders the tile correctly on retry", async () => {
    // The hook makes the worker exit on the first attempt of the tile at (4, 0).
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("RAYLAB_TEST_CRASH_TILE", "4,0");
    const pool = makePool(2);
    const tasks = allTasks("job-crash");

    const results = await Promise.all(tasks.map((task) => pool.run(task)));

    tasks.forEach((task, i) => {
      expect(sameBits(results[i] as Float32Array, expected(task.tile, task.pass))).toBe(true);
    });
    expect(pool.aliveWorkers).toBeGreaterThan(0);
    expect(pool.aliveWorkers).toBeLessThanOrEqual(2);
  });

  it("ignores the crash hook when NODE_ENV is not test", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("RAYLAB_TEST_CRASH_TILE", "0,0");
    const pool = makePool(1);
    const task = allTasks("job-prod")[0] as RenderTask;

    const result = await pool.run(task);

    expect(sameBits(result, expected(task.tile, task.pass))).toBe(true);
  });

  it("rejects a tile whose worker crashes on both attempts", async () => {
    const pool = makePool(1, CRASH_WORKER_URL);

    await expect(pool.run(allTasks("job-dead")[0] as RenderTask)).rejects.toThrow(
      "failed twice",
    );
    expect(pool.aliveWorkers).toBe(0);
  });

  it("rejects a tile whose worker sends a reply of the wrong size on both attempts", async () => {
    const pool = makePool(1, BOGUS_WORKER_URL);

    await expect(pool.run(allTasks("job-bogus")[0] as RenderTask)).rejects.toThrow(
      "failed twice",
    );
    expect(pool.aliveWorkers).toBe(0);
  });

  it("reports a render error without retrying and keeps the worker usable", async () => {
    const pool = makePool(1);
    const broken = { ...allTasks("job-broken")[0], scene: { camera: {} } } as RenderTask;

    await expect(pool.run(broken)).rejects.toThrow('missing key "materials"');
    const task = allTasks("job-broken")[0] as RenderTask;
    const result = await pool.run(task);

    expect(sameBits(result, expected(task.tile, task.pass))).toBe(true);
    expect(pool.aliveWorkers).toBe(1);
  });

  it("runs tasks in first-in, first-out order on a single worker", async () => {
    const pool = makePool(1);
    const completed: number[] = [];
    const tasks = allTasks("job-fifo");

    await Promise.all(
      tasks.map((task, i) =>
        pool.run(task).then(() => {
          completed.push(i);
        }),
      ),
    );

    expect(completed).toEqual(tasks.map((_, i) => i));
  });

  it.each([
    ["an empty job identifier", { jobId: "" }],
    ["an unknown built-in scene", { scene: { builtin: "missing" } }],
    ["a seed on cornell", { scene: { builtin: "cornell", seed: 1 } }],
    ["a job identifier with a space", { jobId: "a b" }],
    ["a tile outside the image", { tile: { x0: 4, y0: 0, w: 5, h: 4 } }],
    ["a tile wider than the tile limit", { tile: { x0: 0, y0: 0, w: 257, h: 1 } }],
    ["a pass past the last one", { pass: 2 }],
    ["a negative pass", { pass: -1 }],
    ["a fractional pass", { pass: 0.5 }],
    ["settings out of range", { settings: { ...SETTINGS, width: 0 } }],
  ])("rejects a task with %s without starting a worker", async (_, change) => {
    const pool = makePool(1);
    const task = { ...allTasks("job-bad")[0], ...change } as RenderTask;

    await expect(pool.run(task)).rejects.toThrow(RangeError);
    expect(pool.aliveWorkers).toBe(0);
  });

  it("renders a built-in scene bit for bit like the main thread", async () => {
    const pool = makePool(1);
    const task = { ...allTasks("job-cornell")[0], scene: { builtin: "cornell" } } as RenderTask;

    const result = await pool.run(task);

    const scene = cornell();
    expect(sameBits(result, renderTile(scene, SETTINGS, task.tile, task.pass))).toBe(true);
  });

  it("answers an unknown built-in scene with an error and keeps the thread serving", async () => {
    const worker = new Worker(WORKER_URL);
    try {
      const reply = once(worker, "message");
      worker.postMessage({
        ...allTasks("job-raw")[0],
        scene: { builtin: "missing" },
        attempt: 0,
      });
      const [message] = (await reply) as [unknown];
      expect(isErrorReply(message)).toBe(true);

      const next = once(worker, "message");
      worker.postMessage({ ...allTasks("job-raw")[0], attempt: 0 });
      const [tile] = (await next) as [unknown];
      expect(isTileReply(tile, allTasks("job-raw")[0] as RenderTask)).toBe(true);
    } finally {
      await worker.terminate();
    }
  });

  it("terminates every worker on close and rejects later work", async () => {
    const pool = makePool(2);
    await Promise.all(allTasks("job-close").map((task) => pool.run(task)));
    expect(pool.aliveWorkers).toBe(2);

    await pool.close();

    expect(pool.aliveWorkers).toBe(0);
    await expect(pool.run(allTasks("job-close")[0] as RenderTask)).rejects.toThrow("closed");
  });

  it("rejects queued and running tasks when closed; a second close is a no-op", async () => {
    const pool = makePool(1);
    const results = allTasks("job-abort").map((task) => pool.run(task));

    const first = pool.close();
    const second = pool.close();
    const outcomes = await Promise.allSettled(results);
    await Promise.all([first, second]);

    expect(outcomes.every((outcome) => outcome.status === "rejected")).toBe(true);
    expect(pool.aliveWorkers).toBe(0);
  });

  it("rejects an invalid size or a non-file worker URL", () => {
    expect(() => new WorkerPool(0, WORKER_URL)).toThrow(RangeError);
    expect(() => new WorkerPool(65, WORKER_URL)).toThrow(RangeError);
    expect(() => new WorkerPool(1.5, WORKER_URL)).toThrow(RangeError);
    expect(() => new WorkerPool(1, new URL("https://example.com/worker.js"))).toThrow(TypeError);
  });
});
