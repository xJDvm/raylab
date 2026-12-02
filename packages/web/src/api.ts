/**
 * Client of the render server: JSON requests and the Server-Sent Events stream
 * of a job. Paths are relative, so the viewer works both behind the Vite dev
 * proxy and when served by the render server itself.
 */

/** Longest JSON reply accepted, in characters. */
const MAX_REPLY_CHARS = 64 * 1024;

/** Largest PNG accepted, in bytes. */
export const MAX_IMAGE_BYTES = 32 * 1024 * 1024;

/** Longest SSE payload accepted, in characters. */
const MAX_EVENT_CHARS = 4096;

/** Longest text taken from the server, such as a message or a scene name, in characters. */
const MAX_TEXT_CHARS = 256;

/** Most scenes accepted in the scene list. */
const MAX_SCENES = 64;

const JOB_ID_PATTERN = /^[A-Za-z0-9-]{1,64}$/;
const SCENE_ID_PATTERN = /^[a-z0-9-]{1,64}$/;

/** Lifecycle of a job on the server. */
export type JobState = "running" | "done" | "error" | "cancelled";

/** A built-in scene offered by the server. */
export interface SceneOption {
  readonly id: string;
  readonly name: string;
  readonly primitives: number;
}

/** Body of `POST /api/jobs`. */
export interface JobRequest {
  readonly scene: string;
  readonly width: number;
  readonly height: number;
  readonly samplesPerPass: number;
  readonly passes: number;
  readonly maxDepth: number;
  readonly seed: number;
}

/** Event of a job's event stream. */
export type JobEvent =
  | {
      readonly type: "pass";
      /** Index of the pass that just completed. */
      readonly pass: number;
      /** Samples per pixel accumulated so far. */
      readonly spp: number;
      /** RMS luminance change since the previous pass, or `null` after the first pass. */
      readonly noise: number | null;
      /** Wall-clock time of the pass, in milliseconds. */
      readonly ms: number;
    }
  | { readonly type: "done" }
  | { readonly type: "error"; readonly message: string }
  | { readonly type: "cancelled" };

/** Callbacks of {@link openEvents}. */
export interface EventHandlers {
  /** Receives every event, in order. The stream is closed after a terminal event. */
  readonly onEvent: (event: JobEvent) => void;
  /** Receives the reason when the stream fails and the browser stops retrying. */
  readonly onFailure: (message: string) => void;
}

/** Event names sent by the server, in the order they can appear. */
const EVENT_NAMES = ["pass", "done", "cancelled"] as const;

/** Object with string keys, as produced by `JSON.parse`. */
type JsonRecord = Readonly<Record<string, unknown>>;

/**
 * Creates a job and returns its identifier.
 *
 * @throws {Error} with the server's message when the request is refused.
 */
export async function createJob(request: JobRequest): Promise<string> {
  const response = await fetch("/api/jobs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
  });
  const body = await readReply(response);
  if (!isRecord(body) || typeof body.id !== "string" || !JOB_ID_PATTERN.test(body.id)) {
    throw new Error("the server returned an invalid job identifier");
  }
  return body.id;
}

/**
 * Asks the server to cancel a running job. The outcome arrives on the event
 * stream as a `cancelled` event; a job that already finished is left as it is.
 *
 * @throws {Error} when the request fails.
 */
export async function cancelJob(id: string): Promise<void> {
  const response = await fetch(jobPath(id), { method: "DELETE" });
  await readReply(response);
}

/** Lists the built-in scenes. @throws {Error} when the reply is not a valid scene list. */
export async function fetchScenes(): Promise<SceneOption[]> {
  const response = await fetch("/api/scenes", { headers: { accept: "application/json" } });
  return parseScenes(await readReply(response));
}

/** URL of the latest PNG of a job. The server marks it `no-store`, so it is always current. */
export function imageUrl(id: string): string {
  return `${jobPath(id)}/image.png`;
}

/**
 * Downloads the latest PNG of a job.
 *
 * @throws {Error} when the request fails or the image is larger than {@link MAX_IMAGE_BYTES}.
 */
export async function fetchImage(id: string): Promise<Blob> {
  const response = await fetch(imageUrl(id));
  if (!response.ok) {
    throw new Error(`image request failed with HTTP ${response.status}`);
  }
  const declared = Number(response.headers.get("content-length"));
  if (declared > MAX_IMAGE_BYTES) {
    throw new Error("the image is too large");
  }
  const blob = await response.blob();
  if (blob.size > MAX_IMAGE_BYTES) {
    throw new Error("the image is too large");
  }
  return blob;
}

/**
 * Opens the event stream of a job. Each event is validated before it is
 * delivered. The stream is closed by the caller's return function, or after
 * a terminal event.
 *
 * @returns a function that closes the stream.
 */
export function openEvents(id: string, handlers: EventHandlers): () => void {
  const source = new EventSource(`${jobPath(id)}/events`);
  const deliver = (data: unknown): void => {
    let event: JobEvent;
    try {
      event = parseJobEvent(data);
    } catch (error) {
      source.close();
      handlers.onFailure(errorText(error));
      return;
    }
    handlers.onEvent(event);
    if (event.type !== "pass") {
      source.close();
    }
  };
  for (const name of EVENT_NAMES) {
    source.addEventListener(name, (event: Event) => {
      if (event instanceof MessageEvent) {
        deliver(event.data);
      }
    });
  }
  source.addEventListener("error", (event: Event) => {
    if (event instanceof MessageEvent) {
      deliver(event.data);
    } else if (source.readyState === EventSource.CLOSED) {
      handlers.onFailure("the connection to the server was lost");
    }
  });
  return () => {
    source.close();
  };
}

/**
 * Parses the payload of one SSE event.
 *
 * @throws {Error} when the payload is too long, is not JSON, or does not match
 *   the documented event shape.
 */
export function parseJobEvent(data: unknown): JobEvent {
  if (typeof data !== "string" || data.length > MAX_EVENT_CHARS) {
    throw new Error("the event payload is not valid");
  }
  let body: unknown;
  try {
    body = JSON.parse(data) as unknown;
  } catch {
    throw new Error("the event payload is not JSON");
  }
  if (!isRecord(body)) {
    throw new Error("the event payload is not an object");
  }
  switch (body.type) {
    case "pass": {
      const { pass, spp, noise, ms } = body;
      if (
        !isCount(pass) ||
        !isCount(spp) ||
        !isNullableNonNegative(noise) ||
        !isNonNegative(ms)
      ) {
        throw new Error("the pass event has invalid fields");
      }
      return { type: "pass", pass, spp, noise, ms };
    }
    case "done":
      return { type: "done" };
    case "cancelled":
      return { type: "cancelled" };
    case "error":
      if (typeof body.message !== "string") {
        throw new Error("the error event has no message");
      }
      return { type: "error", message: body.message.slice(0, MAX_TEXT_CHARS) };
    default:
      throw new Error("the event type is unknown");
  }
}

/**
 * Parses the reply of `GET /api/scenes`.
 *
 * @throws {Error} when the list is too long or an entry is malformed.
 */
export function parseScenes(body: unknown): SceneOption[] {
  if (!isRecord(body) || !Array.isArray(body.scenes) || body.scenes.length > MAX_SCENES) {
    throw new Error("the scene list is not valid");
  }
  return body.scenes.map(parseScene);
}

/** Parses one entry of the scene list. */
function parseScene(value: unknown): SceneOption {
  if (!isRecord(value)) {
    throw new Error("a scene entry is not an object");
  }
  const { id, name, primitives } = value;
  if (
    typeof id !== "string" ||
    !SCENE_ID_PATTERN.test(id) ||
    typeof name !== "string" ||
    name.length === 0 ||
    name.length > MAX_TEXT_CHARS ||
    !isCount(primitives)
  ) {
    throw new Error("a scene entry has invalid fields");
  }
  return { id, name, primitives };
}

/** Path of a job, with the identifier encoded. */
function jobPath(id: string): string {
  return `/api/jobs/${encodeURIComponent(id)}`;
}

/**
 * Reads a JSON reply. Replies with a failing status throw the server's `error`
 * message when it has one.
 *
 * @throws {Error} when the reply is too large, not JSON, or failed.
 */
async function readReply(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text.length > MAX_REPLY_CHARS) {
    throw new Error("the reply from the server is too large");
  }
  let body: unknown;
  try {
    body = JSON.parse(text) as unknown;
  } catch {
    body = undefined;
  }
  if (!response.ok) {
    const message = isRecord(body) && typeof body.error === "string" ? body.error : undefined;
    throw new Error(message ?? `request failed with HTTP ${response.status}`);
  }
  if (body === undefined) {
    throw new Error("the reply from the server is not JSON");
  }
  return body;
}

/** Checks that `value` is a non-array object. */
function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Checks that `value` is a non-negative safe integer. */
function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** Checks that `value` is a finite number that is not negative. */
function isNonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/** Checks that `value` is `null` or a finite non-negative number. */
function isNullableNonNegative(value: unknown): value is number | null {
  return value === null || isNonNegative(value);
}

/** Message of a caught value. */
function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "unexpected error";
}
