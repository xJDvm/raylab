import { parentPort, type MessagePort } from "node:worker_threads";
import process from "node:process";

import {
  bvhStress,
  cornell,
  parseScene,
  renderTile,
  spheres,
  type Scene,
  type Tile,
} from "@raylab/core";

import {
  DEFAULT_SPHERES_SEED,
  MAX_ERROR_LENGTH,
  isBuiltinRef,
  isWireTask,
  type WireTask,
  type WorkerReply,
} from "./protocol.js";

/** Number of parsed scenes kept per worker; the least recently inserted is evicted first. */
const SCENE_CACHE_LIMIT = 4;

/** Parsed scenes keyed by job identifier, so that each job's scene is parsed once per worker. */
const scenes = new Map<string, Scene>();

/**
 * Origin of the tile for which the worker exits on the first attempt. Set only
 * by the test hook `RAYLAB_TEST_CRASH_TILE=x0,y0` when `NODE_ENV` is `test`.
 */
const crashOrigin = readCrashOrigin(process.env);

const port = parentPort;
if (port === null) {
  throw new Error("worker.ts must run inside a worker thread");
}

port.on("message", (message: unknown) => {
  handle(port, message);
});

/**
 * Renders one task and posts the reply. Malformed messages and render errors
 * are reported as error replies; nothing is thrown, so the worker keeps
 * serving tasks after a bad request.
 */
function handle(port: MessagePort, message: unknown): void {
  if (!isWireTask(message)) {
    port.postMessage(errorReply("invalid task message"));
    return;
  }
  if (crashOrigin !== undefined && message.attempt === 0 && sameOrigin(message.tile, crashOrigin)) {
    process.exit(1);
  }
  try {
    const scene = sceneFor(message);
    const data = renderTile(scene, message.settings, message.tile, message.pass);
    const { buffer } = data;
    if (!(buffer instanceof ArrayBuffer)) {
      throw new TypeError("tile buffer is not transferable");
    }
    const reply: WorkerReply = {
      type: "tile",
      jobId: message.jobId,
      pass: message.pass,
      tile: message.tile,
      data,
    };
    port.postMessage(reply, [buffer]);
  } catch (error) {
    port.postMessage(errorReply(error instanceof Error ? error.message : "render failed"));
  }
}

/** Returns the scene of `task`, building or parsing it and caching it on first use. */
function sceneFor(task: WireTask): Scene {
  const cached = scenes.get(task.jobId);
  if (cached !== undefined) {
    return cached;
  }
  const scene = buildScene(task.scene);
  if (scenes.size >= SCENE_CACHE_LIMIT) {
    const oldest = scenes.keys().next().value;
    if (oldest !== undefined) {
      scenes.delete(oldest);
    }
  }
  scenes.set(task.jobId, scene);
  return scene;
}

/**
 * Builds the scene named by a built-in reference, or parses a JSON scene. The
 * message has already been validated, so a built-in reference names a known scene.
 */
function buildScene(source: unknown): Scene {
  if (!isBuiltinRef(source)) {
    return parseScene(source);
  }
  switch (source.builtin) {
    case "cornell":
      return cornell();
    case "spheres":
      return spheres(source.seed ?? DEFAULT_SPHERES_SEED);
    case "bvh-stress":
      return bvhStress();
  }
}

/** Builds an error reply, truncating the message to the protocol limit. */
function errorReply(message: string): WorkerReply {
  return { type: "error", message: message.slice(0, MAX_ERROR_LENGTH) };
}

/** Checks whether a tile starts at the given origin. */
function sameOrigin(tile: Tile, origin: Origin): boolean {
  return tile.x0 === origin.x0 && tile.y0 === origin.y0;
}

/** Top-left corner of a tile. */
interface Origin {
  readonly x0: number;
  readonly y0: number;
}

/**
 * Parses `RAYLAB_TEST_CRASH_TILE` (`x0,y0`), honoured only when `NODE_ENV` is
 * `test`. Any other value, including a malformed one, disables the hook.
 */
function readCrashOrigin(env: Readonly<Record<string, string | undefined>>): Origin | undefined {
  if (env.NODE_ENV !== "test") {
    return undefined;
  }
  const match = /^([0-9]{1,4}),([0-9]{1,4})$/.exec(env.RAYLAB_TEST_CRASH_TILE ?? "");
  if (match === null) {
    return undefined;
  }
  return { x0: Number(match[1]), y0: Number(match[2]) };
}
