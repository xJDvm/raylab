import type { AABB } from "./aabb.js";
import type { Ray } from "./ray.js";
import type { Hit } from "./shapes.js";

/** Number of bins per axis used to evaluate surface-area-heuristic splits. */
const BINS = 12;

/** Largest number of primitives a leaf may hold. */
const LEAF_MAX = 4;

/** Largest depth of any leaf; the root is at depth 0. */
const BVH_MAX_DEPTH = 64;

/** Largest number of primitives accepted by {@link buildBvh}. */
export const BVH_MAX_PRIMITIVES = 1 << 20;

/**
 * Relative padding added to every node box. Boxes must never reject a ray
 * that a primitive accepts, and floating-point rounding in the slab test can
 * otherwise shave a grazing hit off its box.
 */
const BOX_PAD = 1e-9;

/** Stack capacity: one pending far sibling per level plus the near pair. */
const STACK_SIZE = 2 * BVH_MAX_DEPTH + 2;

/** Offsets of origin, direction and inverse direction in the traversal ray buffer. */
const DIR = 3;
const INV = 6;

/** Anything with a bounding box and an intersection routine, such as a sphere or triangle. */
export interface BoundedPrimitive {
  /** Axis-aligned box enclosing the primitive. */
  bounds(): AABB;
  /** Closest intersection of `ray` inside its open interval, or `null`. */
  intersect(ray: Ray): Hit | null;
}

/** Size summary of a built hierarchy. */
export interface BvhStats {
  /** Total number of nodes, interior and leaf. */
  readonly nodes: number;
  /** Number of leaf nodes. */
  readonly leaves: number;
  /** Largest number of edges between the root and a leaf. */
  readonly depth: number;
}

/**
 * Bounding volume hierarchy over a fixed list of primitives, stored as flat
 * typed arrays. Node `i` has its box in `bounds[6i .. 6i+5]` as
 * `minX, minY, minZ, maxX, maxY, maxZ`. Interior nodes keep their left child
 * at `i + 1` and their right child at `offset[i]`. Leaves have `count[i] > 0`
 * and hold the primitives `order[offset[i] .. offset[i] + count[i] - 1]`,
 * which are indices into `prims`.
 *
 * Treat the arrays as read-only; they are exposed for traversal speed only.
 */
export interface Bvh {
  /** Primitives in their original order; `primId` values index this list. */
  readonly prims: readonly BoundedPrimitive[];
  /** Padded node boxes, six numbers per node. */
  readonly bounds: Float64Array;
  /** Right child index for interior nodes, first slot in `order` for leaves. */
  readonly offset: Int32Array;
  /** Primitive count for leaves, zero for interior nodes. */
  readonly count: Int32Array;
  /** Permutation of primitive indices, grouped by leaf. */
  readonly order: Int32Array;
  /** Summary computed during the build. */
  readonly stats: BvhStats;
}

/** Pending subtree of the iterative build. */
interface BuildTask {
  readonly start: number;
  readonly end: number;
  readonly depth: number;
  /** Index of the parent node, or `-1` for the root. */
  readonly parent: number;
  /** True when this task builds the right child of `parent`. */
  readonly right: boolean;
}

/** `⌈log₂ x⌉` for a positive integer `x`. */
function ceilLog2(x: number): number {
  let levels = 0;
  for (let p = 1; p < x; p *= 2) {
    levels += 1;
  }
  return levels;
}

/** Surface area of the box stored at `bounds[off .. off+5]`. */
function areaAt(bounds: Float64Array, off: number): number {
  const dx = bounds[off + 3]! - bounds[off]!;
  const dy = bounds[off + 4]! - bounds[off + 1]!;
  const dz = bounds[off + 5]! - bounds[off + 2]!;
  return 2 * (dx * dy + dy * dz + dz * dx);
}

/** Grows the box `dst[dOff..]` to contain the box `src[sOff..]`. */
function growInto(dst: Float64Array, dOff: number, src: Float64Array, sOff: number): void {
  for (let a = 0; a < 3; a++) {
    dst[dOff + a] = Math.min(dst[dOff + a]!, src[sOff + a]!);
    dst[dOff + 3 + a] = Math.max(dst[dOff + 3 + a]!, src[sOff + 3 + a]!);
  }
}

/** Sets `box[off..off+5]` to the empty box, the identity for {@link growInto}. */
function resetBox(box: Float64Array, off: number): void {
  for (let a = 0; a < 3; a++) {
    box[off + a] = Infinity;
    box[off + 3 + a] = -Infinity;
  }
}

/** Working state of {@link buildBvh}: the arrays under construction. */
class Builder {
  /** Permutation of primitive indices, reordered in place by the splits. */
  readonly order: Int32Array;
  /** Unpadded primitive boxes, six numbers per primitive. */
  private readonly primBounds: Float64Array;
  /** Primitive centroids, three numbers per primitive. */
  private readonly centroids: Float64Array;
  readonly nodeBounds: Float64Array;
  readonly offset: Int32Array;
  readonly count: Int32Array;
  private nodeTotal = 0;
  private leafTotal = 0;
  private maxLeafDepth = 0;

  constructor(prims: readonly BoundedPrimitive[]) {
    const n = prims.length;
    this.primBounds = new Float64Array(6 * n);
    this.centroids = new Float64Array(3 * n);
    this.order = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      this.order[i] = i;
      const box = prims[i]!.bounds();
      const lo = [box.min.x, box.min.y, box.min.z];
      const hi = [box.max.x, box.max.y, box.max.z];
      for (let a = 0; a < 3; a++) {
        this.primBounds[6 * i + a] = lo[a]!;
        this.primBounds[6 * i + 3 + a] = hi[a]!;
        this.centroids[3 * i + a] = (lo[a]! + hi[a]!) / 2;
      }
    }
    const maxNodes = Math.max(0, 2 * n - 1);
    this.nodeBounds = new Float64Array(6 * maxNodes);
    this.offset = new Int32Array(maxNodes);
    this.count = new Int32Array(maxNodes);
  }

  /** Builds the whole tree depth-first and returns the node count, leaf count and leaf depth. */
  run(): BvhStats {
    const n = this.order.length;
    if (n === 0) {
      return { nodes: 0, leaves: 0, depth: 0 };
    }
    const stack: BuildTask[] = [{ start: 0, end: n, depth: 0, parent: -1, right: false }];
    for (let task = stack.pop(); task !== undefined; task = stack.pop()) {
      // The left child is pushed last, so it is popped next and gets index node + 1.
      const node = this.nodeTotal++;
      if (task.parent >= 0 && task.right) {
        this.offset[task.parent] = node;
      }
      this.fitBounds(node, task.start, task.end);
      if (task.end - task.start <= LEAF_MAX) {
        this.offset[node] = task.start;
        this.count[node] = task.end - task.start;
        this.leafTotal++;
        this.maxLeafDepth = Math.max(this.maxLeafDepth, task.depth);
        continue;
      }
      const mid = this.partition(node, task.start, task.end, task.depth);
      stack.push({ start: mid, end: task.end, depth: task.depth + 1, parent: node, right: true });
      stack.push({ start: task.start, end: mid, depth: task.depth + 1, parent: node, right: false });
    }
    return { nodes: this.nodeTotal, leaves: this.leafTotal, depth: this.maxLeafDepth };
  }

  /** Stores the padded union of the boxes of `order[start .. end)` as the box of `node`. */
  private fitBounds(node: number, start: number, end: number): void {
    const off = 6 * node;
    resetBox(this.nodeBounds, off);
    for (let k = start; k < end; k++) {
      growInto(this.nodeBounds, off, this.primBounds, 6 * this.order[k]!);
    }
    let scale = 1;
    for (let a = 0; a < 6; a++) {
      scale = Math.max(scale, Math.abs(this.nodeBounds[off + a]!));
    }
    const pad = BOX_PAD * scale;
    for (let a = 0; a < 3; a++) {
      this.nodeBounds[off + a] = this.nodeBounds[off + a]! - pad;
      this.nodeBounds[off + 3 + a] = this.nodeBounds[off + 3 + a]! + pad;
    }
  }

  /**
   * Splits `order[start .. end)` into two non-empty ranges and returns the
   * first index of the right range. Uses the binned SAH when it is applicable
   * and the depth budget allows it; otherwise splits at the median centroid.
   */
  private partition(node: number, start: number, end: number, depth: number): number {
    const axis = this.widestCentroidAxis(start, end);
    const extent = axis.extent;
    const area = areaAt(this.nodeBounds, 6 * node);
    const sahAllowed = depth + ceilLog2(end - start) < BVH_MAX_DEPTH && extent > 0 && area > 0;
    if (sahAllowed) {
      return this.sahSplit(start, end, axis.axis, axis.lo, extent);
    }
    return this.medianSplit(start, end, axis.axis);
  }

  /** Axis with the largest centroid extent in `order[start .. end)`, with its minimum and extent. */
  private widestCentroidAxis(start: number, end: number): { axis: number; lo: number; extent: number } {
    const range = new Float64Array(6);
    resetBox(range, 0);
    for (let k = start; k < end; k++) {
      const id = this.order[k]!;
      for (let a = 0; a < 3; a++) {
        const c = this.centroids[3 * id + a]!;
        range[a] = Math.min(range[a]!, c);
        range[3 + a] = Math.max(range[3 + a]!, c);
      }
    }
    let axis = 0;
    for (let a = 1; a < 3; a++) {
      if (range[3 + a]! - range[a]! > range[3 + axis]! - range[axis]!) {
        axis = a;
      }
    }
    return { axis, lo: range[axis]!, extent: range[3 + axis]! - range[axis]! };
  }

  /**
   * Binned surface-area-heuristic split along `axis`, where `lo` and `extent`
   * describe the centroid range (`extent > 0`). Returns the first index of the
   * right range.
   */
  private sahSplit(start: number, end: number, axis: number, lo: number, extent: number): number {
    const scale = BINS / extent;
    const binOf = (id: number): number =>
      Math.min(BINS - 1, Math.floor((this.centroids[3 * id + axis]! - lo) * scale));

    const binCount = new Int32Array(BINS);
    const binBounds = new Float64Array(6 * BINS);
    for (let b = 0; b < BINS; b++) {
      resetBox(binBounds, 6 * b);
    }
    for (let k = start; k < end; k++) {
      const id = this.order[k]!;
      const b = binOf(id);
      binCount[b] = binCount[b]! + 1;
      growInto(binBounds, 6 * b, this.primBounds, 6 * id);
    }

    // leftCost[s]: cost of the bins 0..s; the sweep from the right adds the suffix.
    const acc = new Float64Array(6);
    const leftCost = new Float64Array(BINS - 1);
    resetBox(acc, 0);
    let leftCount = 0;
    for (let s = 0; s < BINS - 1; s++) {
      growInto(acc, 0, binBounds, 6 * s);
      leftCount += binCount[s]!;
      leftCost[s] = leftCount * areaAt(acc, 0);
    }
    resetBox(acc, 0);
    let rightCount = 0;
    let bestCost = Infinity;
    let bestSplit = 0;
    for (let b = BINS - 1; b >= 1; b--) {
      growInto(acc, 0, binBounds, 6 * b);
      rightCount += binCount[b]!;
      const s = b - 1;
      const cost = leftCost[s]! + rightCount * areaAt(acc, 0);
      if (cost < bestCost) {
        bestCost = cost;
        bestSplit = s;
      }
    }
    // Bins 0..bestSplit go left. The primitive with the smallest centroid is in
    // bin 0 and the one with the largest is in bin BINS-1, so both sides are non-empty.
    let i = start;
    let j = end - 1;
    while (i <= j) {
      if (binOf(this.order[i]!) <= bestSplit) {
        i++;
      } else {
        const tmp = this.order[i]!;
        this.order[i] = this.order[j]!;
        this.order[j] = tmp;
        j--;
      }
    }
    return i;
  }

  /** Sorts `order[start .. end)` by centroid along `axis` and splits it in the middle. */
  private medianSplit(start: number, end: number, axis: number): number {
    const centroids = this.centroids;
    this.order.subarray(start, end).sort((a, b) => {
      const d = centroids[3 * a + axis]! - centroids[3 * b + axis]!;
      return d !== 0 ? d : a - b;
    });
    return start + Math.floor((end - start) / 2);
  }

  /** Copies the finished arrays, trimmed to the number of nodes actually used. */
  finish(stats: BvhStats): Omit<Bvh, "prims"> {
    return {
      bounds: this.nodeBounds.slice(0, 6 * stats.nodes),
      offset: this.offset.slice(0, stats.nodes),
      count: this.count.slice(0, stats.nodes),
      order: this.order,
      stats,
    };
  }
}

/**
 * Builds a binned SAH bounding volume hierarchy over `prims`.
 *
 * Each split evaluates 12 bins along the widest centroid axis and picks the
 * plane with the lowest surface-area cost. Leaves hold at most 4 primitives.
 * When centroids coincide, or the depth budget of 64 is nearly used up, the
 * node is split at the median so that identical primitives cannot cause
 * unbounded recursion. The build uses an explicit stack.
 *
 * @throws {RangeError} if more than {@link BVH_MAX_PRIMITIVES} primitives are given.
 */
export function buildBvh(prims: readonly BoundedPrimitive[]): Bvh {
  if (prims.length > BVH_MAX_PRIMITIVES) {
    throw new RangeError(`a BVH holds at most ${BVH_MAX_PRIMITIVES} primitives`);
  }
  const builder = new Builder(prims);
  const stats = builder.run();
  return { prims: [...prims], ...builder.finish(stats) };
}

/** Summary of the hierarchy: node, leaf and depth counts. */
export function bvhStats(bvh: Bvh): BvhStats {
  return { ...bvh.stats };
}

/**
 * Slab test of the node `node` against the ray stored in `r` (origin, direction
 * and inverse direction, see {@link intersectBvh}), restricted to `[tMin, tMax]`.
 *
 * Returns the entry parameter, or `Infinity` on a miss. A zero direction
 * component only constrains the origin. A product `0 · ∞` yields NaN, whose
 * comparisons are false, so that axis does not narrow the interval, which is
 * conservative.
 */
function boxEntry(bounds: Float64Array, node: number, r: Float64Array, tMin: number, tMax: number): number {
  let enter = tMin;
  let exit = tMax;
  const base = 6 * node;
  for (let a = 0; a < 3; a++) {
    const lo = bounds[base + a]!;
    const hi = bounds[base + 3 + a]!;
    const o = r[a]!;
    if (r[DIR + a] === 0) {
      if (o < lo || o > hi) {
        return Infinity;
      }
      continue;
    }
    let t0 = (lo - o) * r[INV + a]!;
    let t1 = (hi - o) * r[INV + a]!;
    if (t0 > t1) {
      const swap = t0;
      t0 = t1;
      t1 = swap;
    }
    if (t0 > enter) {
      enter = t0;
    }
    if (t1 < exit) {
      exit = t1;
    }
  }
  return enter <= exit ? enter : Infinity;
}

/**
 * Closest intersection of `ray` with the primitives of `bvh`, or `null`.
 *
 * The result equals a brute-force scan over `bvh.prims`: the smallest `t`
 * wins, and among equal `t` the lowest primitive index. The returned `primId`
 * is that index. Traversal visits the nearer child first, and a subtree is
 * skipped only when its entry lies strictly beyond the best hit found so far.
 */
export function intersectBvh(bvh: Bvh, ray: Ray): Hit | null {
  if (bvh.stats.nodes === 0) {
    return null;
  }
  const r = new Float64Array(9);
  const dirs = [ray.dir.x, ray.dir.y, ray.dir.z];
  const origins = [ray.origin.x, ray.origin.y, ray.origin.z];
  for (let a = 0; a < 3; a++) {
    r[a] = origins[a]!;
    r[DIR + a] = dirs[a]!;
    r[INV + a] = dirs[a] === 0 ? Infinity : 1 / dirs[a]!;
  }

  const stackNode = new Int32Array(STACK_SIZE);
  const stackT = new Float64Array(STACK_SIZE);
  let sp = 0;
  const rootEntry = boxEntry(bvh.bounds, 0, r, ray.tMin, ray.tMax);
  if (rootEntry === Infinity) {
    return null;
  }
  stackNode[sp] = 0;
  stackT[sp] = rootEntry;
  sp++;

  let bestT = ray.tMax;
  let bestId = -1;
  let best: Hit | null = null;
  while (sp > 0) {
    sp--;
    const node = stackNode[sp]!;
    if (stackT[sp]! > bestT) {
      continue;
    }
    const leafCount = bvh.count[node]!;
    if (leafCount > 0) {
      const first = bvh.offset[node]!;
      for (let k = first; k < first + leafCount; k++) {
        const id = bvh.order[k]!;
        const hit = bvh.prims[id]!.intersect(ray);
        if (hit !== null && (hit.t < bestT || (hit.t === bestT && id < bestId))) {
          bestT = hit.t;
          bestId = id;
          best = hit;
        }
      }
      continue;
    }
    const left = node + 1;
    const right = bvh.offset[node]!;
    const tLeft = boxEntry(bvh.bounds, left, r, ray.tMin, bestT);
    const tRight = boxEntry(bvh.bounds, right, r, ray.tMin, bestT);
    const leftIsNear = tLeft <= tRight;
    const nearNode = leftIsNear ? left : right;
    const nearT = leftIsNear ? tLeft : tRight;
    const farNode = leftIsNear ? right : left;
    const farT = leftIsNear ? tRight : tLeft;
    if (farT !== Infinity) {
      stackNode[sp] = farNode;
      stackT[sp] = farT;
      sp++;
    }
    if (nearT !== Infinity) {
      stackNode[sp] = nearNode;
      stackT[sp] = nearT;
      sp++;
    }
  }
  return best === null ? null : { ...best, primId: bestId };
}
