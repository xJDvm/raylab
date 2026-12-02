// Compares BVH traversal with brute force on the bvh-stress scene and prints
// the timings, the speed-up and the hierarchy statistics. Loads the compiled
// @raylab/core package, so run `npm run build` first (`npm run bench` does not).
import { performance } from "node:perf_hooks";
import process from "node:process";
import { parseArgs } from "node:util";

import { Rng, buildBvh, bvhStats, bvhStress, intersectBvh } from "@raylab/core";

/** Primary rays traced per run in the default mode. */
const FULL_RAYS = 10000;

/** Primary rays traced per run with `--quick`, chosen so brute force stays well under 5 s. */
const QUICK_RAYS = 1024;

/** Largest accepted value of `--rays`. */
const MAX_RAYS = 100000;

/** Seed of the primary ray stream, so every run traces the same rays. */
const RAY_SEED = 1;

/** Rays traced before timing, so that the JIT has compiled the hot paths. */
const WARMUP_RAYS = 64;

/** Timed BVH runs; the fastest is reported to reduce scheduler noise. */
const BVH_REPEATS = 3;

const USAGE = "usage: npm run bench -- [--quick] [--rays N]";

/**
 * Reads `--quick` and `--rays N` from the command line.
 *
 * @param {string[]} argv arguments after the script name
 * @returns {{ quick: boolean, rays: number }}
 * @throws {TypeError} on unknown flags (from `parseArgs`).
 * @throws {RangeError} if `--rays` is not an integer in `[1, MAX_RAYS]`.
 */
function parseOptions(argv) {
  const { values } = parseArgs({
    args: argv,
    options: { quick: { type: "boolean" }, rays: { type: "string" } },
    strict: true,
  });
  const quick = values.quick === true;
  let rays = quick ? QUICK_RAYS : FULL_RAYS;
  if (values.rays !== undefined) {
    if (!/^[1-9][0-9]*$/.test(values.rays) || Number(values.rays) > MAX_RAYS) {
      throw new RangeError(`--rays must be an integer in [1, ${MAX_RAYS}]`);
    }
    rays = Number(values.rays);
  }
  return { quick, rays };
}

/**
 * Primary rays of the scene's camera. Pixel positions come from a counter
 * based stream keyed by the ray index, so the rays are the same on every run.
 *
 * @param {import("@raylab/core").Scene} scene
 * @param {number} count number of rays
 * @returns {import("@raylab/core").Ray[]}
 */
function primaryRays(scene, count) {
  const rays = new Array(count);
  for (let i = 0; i < count; i++) {
    const rng = Rng.forPixel(RAY_SEED, i, 0, 0);
    rays[i] = scene.camera.ray(rng.next(), rng.next(), rng);
  }
  return rays;
}

/**
 * Closest hit of every ray through the BVH. Misses store `Infinity` and `-1`.
 *
 * @param {import("@raylab/core").Bvh} bvh
 * @param {import("@raylab/core").Ray[]} rays
 * @param {Float64Array} ts receives the hit parameters
 * @param {Int32Array} ids receives the primitive indices
 */
function traceBvh(bvh, rays, ts, ids) {
  for (let i = 0; i < rays.length; i++) {
    const hit = intersectBvh(bvh, rays[i]);
    ts[i] = hit === null ? Infinity : hit.t;
    ids[i] = hit === null ? -1 : hit.primId;
  }
}

/**
 * Closest hit of every ray by testing every primitive. Ties in `t` go to the
 * lowest index, which is the order the BVH guarantees.
 *
 * @param {readonly import("@raylab/core").BoundedPrimitive[]} prims
 * @param {import("@raylab/core").Ray[]} rays
 * @param {Float64Array} ts receives the hit parameters
 * @param {Int32Array} ids receives the primitive indices
 */
function traceBrute(prims, rays, ts, ids) {
  for (let i = 0; i < rays.length; i++) {
    let bestT = Infinity;
    let bestId = -1;
    for (let id = 0; id < prims.length; id++) {
      const hit = prims[id].intersect(rays[i]);
      if (hit !== null && hit.t < bestT) {
        bestT = hit.t;
        bestId = id;
      }
    }
    ts[i] = bestT;
    ids[i] = bestId;
  }
}

/**
 * Wall-clock time of `fn` in milliseconds.
 *
 * @param {() => void} fn
 * @returns {number}
 */
function timed(fn) {
  const start = performance.now();
  fn();
  return performance.now() - start;
}

/**
 * Times the BVH and brute force over the same rays and checks that they agree.
 *
 * @param {import("@raylab/core").Scene} scene
 * @param {import("@raylab/core").Ray[]} rays
 * @returns {{ bvhMs: number, bruteMs: number, mismatches: number, hits: number }}
 */
function measure(scene, rays) {
  const n = rays.length;
  const prims = scene.bvh.prims;
  const warm = rays.slice(0, Math.min(n, WARMUP_RAYS));
  traceBvh(scene.bvh, warm, new Float64Array(warm.length), new Int32Array(warm.length));
  traceBrute(prims, warm, new Float64Array(warm.length), new Int32Array(warm.length));

  const bvhT = new Float64Array(n);
  const bvhId = new Int32Array(n);
  const bruteT = new Float64Array(n);
  const bruteId = new Int32Array(n);
  let bvhMs = Infinity;
  for (let r = 0; r < BVH_REPEATS; r++) {
    bvhMs = Math.min(bvhMs, timed(() => traceBvh(scene.bvh, rays, bvhT, bvhId)));
  }
  const bruteMs = timed(() => traceBrute(prims, rays, bruteT, bruteId));

  let mismatches = 0;
  let hits = 0;
  for (let i = 0; i < n; i++) {
    if (bvhT[i] !== bruteT[i] || bvhId[i] !== bruteId[i]) {
      mismatches++;
    }
    if (bruteT[i] !== Infinity) {
      hits++;
    }
  }
  return { bvhMs, bruteMs, mismatches, hits };
}

/**
 * Entry point: parses the arguments, runs the benchmark and prints the report.
 *
 * @param {string[]} argv arguments after the script name
 */
function main(argv) {
  let options;
  try {
    options = parseOptions(argv);
  } catch (err) {
    process.stderr.write(`${err.message}\n${USAGE}\n`);
    process.exitCode = 2;
    return;
  }
  const { quick, rays: count } = options;

  const scene = bvhStress();
  const prims = scene.bvh.prims;
  const rays = primaryRays(scene, count);
  const buildMs = timed(() => buildBvh(prims));
  const result = measure(scene, rays);
  if (result.mismatches > 0) {
    process.stderr.write(`BVH disagrees with brute force on ${result.mismatches} of ${count} rays\n`);
    process.exitCode = 1;
    return;
  }

  const stats = bvhStats(scene.bvh);
  const perRay = (ms) => ((ms * 1000) / count).toFixed(1);
  const lines = [
    `bvh-stress: ${prims.length} primitives, ${count} primary rays${quick ? " (quick)" : ""}`,
    `BVH build:     ${buildMs.toFixed(2)} ms`,
    `BVH stats:     ${stats.nodes} nodes, ${stats.leaves} leaves, depth ${stats.depth}`,
    `brute force:   ${result.bruteMs.toFixed(2)} ms (${perRay(result.bruteMs)} us per ray)`,
    `BVH traverse:  ${result.bvhMs.toFixed(2)} ms (${perRay(result.bvhMs)} us per ray, best of ${BVH_REPEATS})`,
    `speed-up:      ${(result.bruteMs / result.bvhMs).toFixed(1)}x`,
    `hits:          ${result.hits} of ${count} rays; BVH and brute force agree`,
  ];
  process.stdout.write(`${lines.join("\n")}\n`);
}

main(process.argv.slice(2));
