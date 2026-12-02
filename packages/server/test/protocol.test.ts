import type { Settings, Tile } from "@raylab/core";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  BUILTIN_SCENE_IDS,
  MAX_ERROR_LENGTH,
  MAX_JOB_ID_LENGTH,
  MAX_TILE_SIDE,
  builtinRefError,
  isBuiltinRef,
  isBuiltinSceneId,
  isErrorReply,
  isJobId,
  isRenderTask,
  isSettings,
  isTile,
  isTileReply,
  isWireTask,
  type RenderTask,
} from "../src/protocol.js";

/** Settings with every field in its valid range; sizes stay small so generated tiles are cheap. */
const settingsArb: fc.Arbitrary<Settings> = fc.record({
  width: fc.integer({ min: 1, max: 600 }),
  height: fc.integer({ min: 1, max: 600 }),
  samplesPerPass: fc.integer({ min: 1, max: 4096 }),
  passes: fc.integer({ min: 1, max: 4096 }),
  maxDepth: fc.integer({ min: 1, max: 256 }),
  seed: fc.integer({ min: 0, max: 0xffffffff }),
});

/** A tile that lies inside the image described by `settings`. */
function insideTile(settings: Settings): fc.Arbitrary<Tile> {
  return fc.integer({ min: 0, max: settings.width - 1 }).chain((x0) =>
    fc.integer({ min: 0, max: settings.height - 1 }).chain((y0) =>
      fc
        .tuple(
          fc.integer({ min: 1, max: Math.min(MAX_TILE_SIDE, settings.width - x0) }),
          fc.integer({ min: 1, max: Math.min(MAX_TILE_SIDE, settings.height - y0) }),
        )
        .map(([w, h]) => ({ x0, y0, w, h })),
    ),
  );
}

/** A complete valid task with a scene placeholder. */
const taskArb: fc.Arbitrary<RenderTask> = settingsArb.chain((settings) =>
  fc
    .tuple(
      fc.stringMatching(/^[A-Za-z0-9-]{1,64}$/),
      insideTile(settings),
      fc.integer({ min: 0, max: settings.passes - 1 }),
    )
    .map(([jobId, tile, pass]) => ({ jobId, scene: {}, settings, tile, pass })),
);

describe("protocol validators", () => {
  it("accepts every well-formed task", () => {
    fc.assert(fc.property(taskArb, (task) => isRenderTask(task)));
  });

  it("accepts a task with attempt 0 or 1 as a wire task and nothing else", () => {
    fc.assert(
      fc.property(taskArb, fc.integer({ min: 0, max: 1 }), (task, attempt) => {
        expect(isWireTask({ ...task, attempt })).toBe(true);
        expect(isWireTask({ ...task, attempt: 2 })).toBe(false);
        expect(isWireTask({ ...task, attempt: -1 })).toBe(false);
      }),
    );
  });

  it("rejects a tile that sticks out of the image by one pixel", () => {
    fc.assert(
      fc.property(settingsArb, (settings) => {
        const x0 = settings.width - 1;
        expect(isTile({ x0, y0: 0, w: 2, h: 1 }, settings)).toBe(false);
        expect(isTile({ x0, y0: 0, w: 1, h: 1 }, settings)).toBe(true);
        const y0 = settings.height - 1;
        expect(isTile({ x0: 0, y0, w: 1, h: 2 }, settings)).toBe(false);
      }),
    );
  });

  it("rejects tiles wider or taller than the tile limit", () => {
    const settings: Settings = {
      width: 1000,
      height: 1000,
      samplesPerPass: 1,
      passes: 1,
      maxDepth: 1,
      seed: 0,
    };
    expect(isTile({ x0: 0, y0: 0, w: MAX_TILE_SIDE, h: MAX_TILE_SIDE }, settings)).toBe(true);
    expect(isTile({ x0: 0, y0: 0, w: MAX_TILE_SIDE + 1, h: 1 }, settings)).toBe(false);
    expect(isTile({ x0: 0, y0: 0, w: 1, h: MAX_TILE_SIDE + 1 }, settings)).toBe(false);
  });

  it("rejects arbitrary values as tasks", () => {
    fc.assert(
      fc.property(fc.anything(), (value) => {
        expect(isRenderTask(value)).toBe(false);
        expect(isSettings(value)).toBe(false);
      }),
    );
  });

  it("accepts only job identifiers of 1 to 64 safe characters", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 80 }), (id) => {
        const expected = /^[A-Za-z0-9-]+$/.test(id) && id.length <= MAX_JOB_ID_LENGTH;
        expect(isJobId(id)).toBe(expected);
      }),
    );
  });

  it("accepts a tile reply only with exactly tile.w · tile.h · 3 values", () => {
    fc.assert(
      fc.property(taskArb, fc.integer({ min: 0, max: 400 }), (task, length) => {
        const expectedLength = task.tile.w * task.tile.h * 3;
        const reply = {
          type: "tile",
          jobId: task.jobId,
          pass: task.pass,
          tile: { ...task.tile },
          data: new Float32Array(length),
        };
        expect(isTileReply(reply, task)).toBe(length === expectedLength);
      }),
    );
  });

  it("rejects a tile reply that answers a different job, pass or tile", () => {
    fc.assert(
      fc.property(taskArb, (task) => {
        const data = new Float32Array(task.tile.w * task.tile.h * 3);
        const base = { type: "tile", jobId: task.jobId, pass: task.pass, tile: task.tile, data };
        expect(isTileReply(base, task)).toBe(true);
        expect(isTileReply({ ...base, jobId: `${task.jobId}x` }, task)).toBe(false);
        expect(isTileReply({ ...base, pass: task.pass + 1 }, task)).toBe(false);
        const moved = { ...task.tile, x0: task.tile.x0 + 1 };
        expect(isTileReply({ ...base, tile: moved }, task)).toBe(false);
        expect(isTileReply({ ...base, data: Array.from(data) }, task)).toBe(false);
      }),
    );
  });

  it("accepts an error reply only with a message of 1 to 512 characters", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 600 }), (message) => {
        const expected = message.length >= 1 && message.length <= MAX_ERROR_LENGTH;
        expect(isErrorReply({ type: "error", message })).toBe(expected);
      }),
    );
    expect(isErrorReply({ type: "error", message: 42 })).toBe(false);
    expect(isErrorReply({ type: "tile", message: "x" })).toBe(false);
  });
});

/** Expected reasons for the rejected references above. */
const BUILTIN_ERROR = "builtin must be one of cornell, spheres, bvh-stress";
const SEED_ERROR_SCOPE = "seed applies only to the spheres scene";
const SEED_RANGE_ERROR = "seed must be an integer in [0, 4294967295]";

describe("built-in scene references", () => {
  it("names exactly the three built-in scenes", () => {
    expect([...BUILTIN_SCENE_IDS]).toEqual(["cornell", "spheres", "bvh-stress"]);
    for (const id of BUILTIN_SCENE_IDS) {
      expect(isBuiltinSceneId(id)).toBe(true);
    }
    for (const value of ["Cornell", "bvh_stress", "", "constructor", 1, null]) {
      expect(isBuiltinSceneId(value)).toBe(false);
    }
  });

  it.each([
    ["cornell", { builtin: "cornell" }],
    ["bvh-stress", { builtin: "bvh-stress" }],
    ["spheres without a seed", { builtin: "spheres" }],
    ["spheres with seed 0", { builtin: "spheres", seed: 0 }],
    ["spheres with the largest seed", { builtin: "spheres", seed: 0xffffffff }],
    ["spheres with an explicit undefined seed", { builtin: "spheres", seed: undefined }],
  ])("accepts %s", (_name, ref) => {
    expect(builtinRefError(ref)).toBeUndefined();
    expect(isBuiltinRef(ref)).toBe(true);
  });

  it.each([
    ["an unknown scene id", { builtin: "missing" }, BUILTIN_ERROR],
    ["a missing scene id", { seed: 1 }, BUILTIN_ERROR],
    ["a scene id that is not a string", { builtin: 3 }, BUILTIN_ERROR],
    ["an unknown key", { builtin: "cornell", extra: 1 }, "extra is not a known field"],
    ["a seed on cornell", { builtin: "cornell", seed: 1 }, SEED_ERROR_SCOPE],
    ["a seed on bvh-stress", { builtin: "bvh-stress", seed: 1 }, SEED_ERROR_SCOPE],
    ["a negative seed", { builtin: "spheres", seed: -1 }, SEED_RANGE_ERROR],
    ["a seed of 2^32", { builtin: "spheres", seed: 0x100000000 }, SEED_RANGE_ERROR],
    ["a fractional seed", { builtin: "spheres", seed: 1.5 }, SEED_RANGE_ERROR],
    ["a string seed", { builtin: "spheres", seed: "1" }, SEED_RANGE_ERROR],
    ["a NaN seed", { builtin: "spheres", seed: Number.NaN }, SEED_RANGE_ERROR],
    ["an array", [], "must be a JSON object"],
    ["null", null, "must be a JSON object"],
  ])("rejects %s with a reason", (_name, ref, reason) => {
    expect(builtinRefError(ref)).toBe(reason);
    expect(isBuiltinRef(ref)).toBe(false);
  });

  it("accepts a render task whose scene is a built-in reference", () => {
    const task = {
      jobId: "job-builtin",
      scene: { builtin: "spheres", seed: 3 },
      settings: { width: 8, height: 6, samplesPerPass: 1, passes: 1, maxDepth: 2, seed: 1 },
      tile: { x0: 0, y0: 0, w: 8, h: 6 },
      pass: 0,
    };
    expect(isRenderTask(task)).toBe(true);
    expect(isWireTask({ ...task, attempt: 0 })).toBe(true);
  });

  it("rejects a render task whose built-in reference is invalid", () => {
    const task = {
      jobId: "job-builtin",
      scene: { builtin: "missing" },
      settings: { width: 8, height: 6, samplesPerPass: 1, passes: 1, maxDepth: 2, seed: 1 },
      tile: { x0: 0, y0: 0, w: 8, h: 6 },
      pass: 0,
    };
    expect(isRenderTask(task)).toBe(false);
    expect(isRenderTask({ ...task, scene: { builtin: "cornell", seed: 2 } })).toBe(false);
    expect(isRenderTask({ ...task, scene: { builtin: "spheres", seed: 2 ** 32 } })).toBe(false);
  });

  it("still accepts a JSON scene that is not a built-in reference", () => {
    const task = {
      jobId: "job-json",
      scene: { camera: {} },
      settings: { width: 8, height: 6, samplesPerPass: 1, passes: 1, maxDepth: 2, seed: 1 },
      tile: { x0: 0, y0: 0, w: 8, h: 6 },
      pass: 0,
    };
    expect(isRenderTask(task)).toBe(true);
    expect(isRenderTask({ ...task, scene: undefined })).toBe(false);
  });

  it("agrees with builtinRefError on arbitrary values", () => {
    fc.assert(
      fc.property(fc.anything(), (value) => {
        const valid = isBuiltinRef(value);
        expect(valid).toBe(builtinRefError(value) === undefined);
        if (valid) {
          expect(value).toMatchObject({ builtin: expect.any(String) });
        }
      }),
      { numRuns: 300 },
    );
  });
});
