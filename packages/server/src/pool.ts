import { Worker } from "node:worker_threads";

import {
  isErrorReply,
  isRenderTask,
  isTileReply,
  type RenderTask,
  type WireTask,
} from "./protocol.js";

export type { RenderTask } from "./protocol.js";

/** Largest number of worker threads in one pool. */
const MAX_POOL_SIZE = 64;

/** A task waiting for a worker, with the number of failed attempts so far. */
interface Pending {
  readonly task: RenderTask;
  readonly attempt: number;
  readonly resolve: (data: Float32Array) => void;
  readonly reject: (error: Error) => void;
}

/** One worker thread of the pool and the task it is rendering, if any. */
interface Slot {
  /** Running thread, or `undefined` before the first task and after a failure. */
  worker: Worker | undefined;
  /** Task in flight on `worker`. */
  current: Pending | undefined;
}

/**
 * Fixed-size pool of worker threads that render tiles.
 *
 * Tasks are queued first in, first out and given to the first idle worker.
 * Workers are started on demand. Each message is validated on both sides: a
 * reply that does not match the task, or a worker that exits or throws, makes
 * the pool discard that worker and retry the task once on a new worker. A
 * render error reported by a healthy worker is not retried; it rejects the
 * task at once.
 */
export class WorkerPool {
  readonly #workerUrl: URL;
  readonly #slots: Slot[];
  readonly #queue: Pending[] = [];
  #closed = false;
  #closing: Promise<void> | undefined;

  /**
   * @param size number of worker threads, an integer in `[1, 64]`.
   * @param workerUrl `file:` URL of the compiled worker module, normally
   *   `new URL("./worker.js", import.meta.url)` from the built `dist` folder.
   * @throws {RangeError} if `size` is out of range.
   * @throws {TypeError} if `workerUrl` is not a `file:` URL.
   */
  constructor(size: number, workerUrl: URL) {
    if (!Number.isSafeInteger(size) || size < 1 || size > MAX_POOL_SIZE) {
      throw new RangeError(`pool size must be an integer in [1, ${MAX_POOL_SIZE}], got ${size}`);
    }
    if (workerUrl.protocol !== "file:") {
      throw new TypeError("worker URL must be a file: URL");
    }
    this.#workerUrl = workerUrl;
    this.#slots = Array.from({ length: size }, () => ({ worker: undefined, current: undefined }));
  }

  /** Number of worker threads that are currently running. */
  get aliveWorkers(): number {
    return this.#slots.filter((slot) => slot.worker !== undefined).length;
  }

  /**
   * Renders one tile of one pass on a worker.
   *
   * @returns the tile's linear RGB sums, as described by `renderTile`.
   * @throws {RangeError} (as a rejection) if the task is malformed; the task is
   *   then never sent to a worker.
   * @throws {Error} (as a rejection) if the pool is closed, the render fails in
   *   the worker, or the tile fails on two workers in a row.
   */
  run(task: RenderTask): Promise<Float32Array> {
    return new Promise((resolve, reject) => {
      if (this.#closed) {
        reject(new Error("worker pool is closed"));
        return;
      }
      if (!isRenderTask(task)) {
        reject(new RangeError("invalid render task: check jobId, scene, settings, tile and pass"));
        return;
      }
      this.#queue.push({ task, attempt: 0, resolve, reject });
      this.#dispatch();
    });
  }

  /**
   * Stops every worker thread. Queued tasks and the task in flight on each
   * worker are rejected. Resolves once all threads have exited. Calling it
   * again returns the same promise.
   */
  close(): Promise<void> {
    this.#closing ??= this.#shutdown();
    return this.#closing;
  }

  /** Rejects all pending work and terminates every running thread. */
  async #shutdown(): Promise<void> {
    this.#closed = true;
    const error = new Error("worker pool closed");
    for (const pending of this.#queue.splice(0)) {
      pending.reject(error);
    }
    const exits: Promise<number>[] = [];
    for (const slot of this.#slots) {
      const worker = slot.worker;
      const current = slot.current;
      slot.worker = undefined;
      slot.current = undefined;
      current?.reject(error);
      if (worker !== undefined) {
        exits.push(worker.terminate());
      }
    }
    await Promise.all(exits);
  }

  /** Hands queued tasks to idle slots, in order, until one of the two runs out. */
  #dispatch(): void {
    for (const slot of this.#slots) {
      if (this.#queue.length === 0) {
        return;
      }
      if (slot.current === undefined) {
        const next = this.#queue.shift();
        if (next !== undefined) {
          this.#send(slot, next);
        }
      }
    }
  }

  /** Posts `pending` to the slot's worker, starting the worker if needed. */
  #send(slot: Slot, pending: Pending): void {
    const worker = slot.worker ?? this.#start(slot);
    const { jobId, scene, settings, tile, pass } = pending.task;
    const message: WireTask = { jobId, scene, settings, tile, pass, attempt: pending.attempt };
    slot.current = pending;
    try {
      worker.postMessage(message);
    } catch (error) {
      // Not caused by the worker, e.g. a scene that cannot be cloned: fail the task only.
      slot.current = undefined;
      pending.reject(error instanceof Error ? error : new Error("task could not be sent"));
    }
  }

  /** Starts a worker thread for `slot` and wires its events to the pool. */
  #start(slot: Slot): Worker {
    const worker = new Worker(this.#workerUrl);
    worker.on("message", (reply: unknown) => {
      this.#onReply(slot, worker, reply);
    });
    worker.on("error", () => {
      this.#onFailure(slot, worker);
    });
    worker.on("exit", () => {
      this.#onFailure(slot, worker);
    });
    slot.worker = worker;
    return worker;
  }

  /** Handles a message from `worker`, after checking that it answers the task in flight. */
  #onReply(slot: Slot, worker: Worker, reply: unknown): void {
    const pending = slot.current;
    if (slot.worker !== worker || pending === undefined) {
      return;
    }
    if (isTileReply(reply, pending.task)) {
      slot.current = undefined;
      pending.resolve(reply.data);
    } else if (isErrorReply(reply)) {
      slot.current = undefined;
      pending.reject(new Error(reply.message));
    } else {
      // A reply that does not match the protocol: the worker cannot be trusted.
      this.#discard(slot, worker);
      this.#retryOrFail(pending);
    }
    this.#dispatch();
  }

  /** Handles the death of `worker`: retries its task once and frees the slot. */
  #onFailure(slot: Slot, worker: Worker): void {
    if (slot.worker !== worker) {
      // Stale event from a worker that was already discarded.
      return;
    }
    const pending = slot.current;
    this.#discard(slot, worker);
    if (pending !== undefined) {
      this.#retryOrFail(pending);
    }
    this.#dispatch();
  }

  /** Forgets `worker` and makes sure its thread is stopped. */
  #discard(slot: Slot, worker: Worker): void {
    slot.worker = undefined;
    slot.current = undefined;
    void worker.terminate();
  }

  /** Requeues a task whose worker failed, or rejects it if it has already been retried. */
  #retryOrFail(pending: Pending): void {
    if (pending.attempt === 0) {
      this.#queue.push({ ...pending, attempt: 1 });
    } else {
      pending.reject(new Error("render worker failed twice; the tile was not rendered"));
    }
  }
}
