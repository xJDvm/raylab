import {
  createServer as createHttpServer,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type ServerResponse,
} from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { listScenes, type SceneInfo } from "@raylab/core";

import type { ServerConfig } from "./config.js";
import {
  JobLimitError,
  JobNotFoundError,
  JobRequestError,
  type JobEvent,
  type JobManager,
  type JobSnapshot,
} from "./jobs.js";
import { isJobId } from "./protocol.js";
import { loadStaticFile } from "./static.js";

/** Largest accepted request body, in bytes. Checked before the body is parsed. */
export const MAX_BODY_BYTES = 4096;

/** Interval between SSE heartbeat comments, in milliseconds. */
export const HEARTBEAT_INTERVAL_MS = 15_000;

/** Reconnection delay sent to `EventSource` clients, in milliseconds. */
export const SSE_RETRY_MS = 2000;

/** Longest error message sent to a client, in characters. */
const MAX_MESSAGE_LENGTH = 200;

/** Time allowed to receive the request headers, in milliseconds. */
const HEADERS_TIMEOUT_MS = 10_000;

/** Time allowed to receive a whole request, in milliseconds. */
const REQUEST_TIMEOUT_MS = 30_000;

/** Idle time before a keep-alive connection is closed, in milliseconds. */
const KEEP_ALIVE_TIMEOUT_MS = 5_000;

/** Number of TCP connections accepted at the same time; further connections are closed. */
export const MAX_CONNECTIONS = 256;

/** Matches `/api/jobs/:id`, `/api/jobs/:id/events` and `/api/jobs/:id/image.png`. */
const JOB_PATH = /^\/api\/jobs\/([^/]+)(?:\/(events|image\.png))?$/;

const NO_JOB_MESSAGE = "no job has this identifier";

/** Headers sent with every response, whatever its status or content. */
const SECURITY_HEADERS: OutgoingHttpHeaders = {
  "content-security-policy": "default-src 'self'",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
};

/** Headers sent with every JSON and image response, which must never be cached. */
const API_HEADERS: OutgoingHttpHeaders = {
  ...SECURITY_HEADERS,
  "cache-control": "no-store",
};

/** Media type that `POST /api/jobs` accepts. */
const JSON_MEDIA_TYPE = "application/json";

/** Dependencies that the HTTP server is built from. */
export interface RenderServerDeps {
  /** Job manager that runs the renders; {@link RenderServer.close} closes it. */
  readonly jobs: JobManager;
  /** `file:` URL of the built viewer directory, served for paths that are not API routes. */
  readonly webRoot: URL;
}

/** HTTP front end of the render service. */
export interface RenderServer {
  /**
   * Binds to `config.host` and `config.port`.
   *
   * @returns the base URL the server listens on.
   * @throws {Error} if the address cannot be bound.
   */
  listen(): Promise<URL>;
  /**
   * Stops accepting connections, ends open event streams, cancels running jobs
   * and stops the worker pool. Calling it again returns the same promise.
   */
  close(): Promise<void>;
}

/** Request body larger than {@link MAX_BODY_BYTES}. */
class BodyTooLargeError extends Error {}

/** Request body that is not a JSON document. */
class BodyNotJsonError extends Error {}

/** Shared state that the request handlers read. */
interface Context {
  readonly jobs: JobManager;
  readonly webRoot: string;
  readonly scenes: () => SceneInfo[];
}

/**
 * Creates the HTTP server for the render service. The server does not listen
 * until {@link RenderServer.listen} is called.
 *
 * Routes: `GET /healthz`, `GET /api/scenes`, `POST /api/jobs` (201, 400, 413,
 * 415, 429), `GET|DELETE /api/jobs/:id`, `GET /api/jobs/:id/events` (SSE),
 * `GET /api/jobs/:id/image.png`. Any other `GET` or `HEAD` path is served from
 * `webRoot`. Unknown API paths answer 404 JSON and wrong methods answer 405.
 *
 * @param config server configuration; `host` and `port` are used by `listen`.
 * @param deps the job manager and the viewer directory.
 * @returns the server wrapper.
 */
export function createServer(config: ServerConfig, deps: RenderServerDeps): RenderServer {
  let sceneList: SceneInfo[] | undefined;
  const context: Context = {
    jobs: deps.jobs,
    webRoot: path.resolve(fileURLToPath(deps.webRoot)),
    scenes: () => (sceneList ??= listScenes()),
  };
  const http = createHttpServer((req, res) => {
    handleRequest(req, res, context).catch(() => {
      failInternal(res);
    });
  });
  http.maxConnections = MAX_CONNECTIONS;
  http.headersTimeout = HEADERS_TIMEOUT_MS;
  http.requestTimeout = REQUEST_TIMEOUT_MS;
  http.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;

  let closing: Promise<void> | undefined;

  const stop = async (): Promise<void> => {
    const stopped = http.listening
      ? new Promise<void>((resolve) => {
          http.close(() => {
            resolve();
          });
        })
      : Promise.resolve();
    http.closeAllConnections();
    await deps.jobs.close();
    await stopped;
  };

  return {
    listen(): Promise<URL> {
      return new Promise<URL>((resolve, reject) => {
        const onError = (error: Error): void => {
          reject(error);
        };
        http.once("error", onError);
        http.listen(config.port, config.host, () => {
          http.off("error", onError);
          const address = http.address();
          if (address === null || typeof address === "string") {
            reject(new Error("server is not bound to a TCP port"));
            return;
          }
          const host = config.host.includes(":") ? `[${config.host}]` : config.host;
          resolve(new URL(`http://${host}:${address.port}/`));
        });
      });
    },
    close(): Promise<void> {
      closing ??= stop();
      return closing;
    },
  };
}

/** Routes one request. Rejections are turned into a 500 response by the caller. */
async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  context: Context,
): Promise<void> {
  const method = req.method ?? "";
  const { pathname } = new URL(req.url ?? "/", "http://localhost");

  if (pathname === "/healthz") {
    if (isGetOrHead(method)) {
      sendJson(res, 200, { status: "ok" });
    } else {
      sendMethodNotAllowed(res, "GET, HEAD");
    }
    return;
  }
  if (pathname === "/api/scenes") {
    if (isGetOrHead(method)) {
      sendJson(res, 200, { scenes: context.scenes() });
    } else {
      sendMethodNotAllowed(res, "GET, HEAD");
    }
    return;
  }
  if (pathname === "/api/jobs") {
    if (method === "POST") {
      await createJob(req, res, context.jobs);
    } else {
      sendMethodNotAllowed(res, "POST");
    }
    return;
  }
  const match = JOB_PATH.exec(pathname);
  if (match !== null) {
    await handleJob(req, res, context.jobs, match[1] ?? "", match[2]);
    return;
  }
  if (pathname.startsWith("/api/")) {
    sendError(res, 404, "not found");
    return;
  }
  await handleStatic(req, res, context.webRoot, pathname);
}

/** `POST /api/jobs`: reads, validates and starts a job. */
async function createJob(
  req: IncomingMessage,
  res: ServerResponse,
  jobs: JobManager,
): Promise<void> {
  if (!isJsonContentType(req.headers["content-type"])) {
    sendError(res, 415, `content-type must be ${JSON_MEDIA_TYPE}`);
    return;
  }
  try {
    const body = await readJsonBody(req);
    const id = jobs.create(body);
    sendJson(res, 201, { id }, { location: `/api/jobs/${id}` });
  } catch (error) {
    sendFailure(res, error);
  }
}

/** Routes the `/api/jobs/:id` family. */
async function handleJob(
  req: IncomingMessage,
  res: ServerResponse,
  jobs: JobManager,
  id: string,
  sub: string | undefined,
): Promise<void> {
  if (!isJobId(id)) {
    sendError(res, 404, NO_JOB_MESSAGE);
    return;
  }
  const method = req.method ?? "";
  if (sub === undefined) {
    if (method === "DELETE") {
      jobs.cancel(id);
    } else if (!isGetOrHead(method)) {
      sendMethodNotAllowed(res, "GET, HEAD, DELETE");
      return;
    }
    sendJobState(res, jobs, id);
    return;
  }
  if (sub === "events") {
    if (method === "GET") {
      openEventStream(res, jobs, id);
    } else {
      sendMethodNotAllowed(res, "GET");
    }
    return;
  }
  if (isGetOrHead(method)) {
    sendImage(res, jobs, id);
  } else {
    sendMethodNotAllowed(res, "GET, HEAD");
  }
}

/** Sends the state of a job as JSON, or 404 when it is unknown or has expired. */
function sendJobState(res: ServerResponse, jobs: JobManager, id: string): void {
  const snapshot = jobs.get(id);
  if (snapshot === undefined) {
    sendError(res, 404, NO_JOB_MESSAGE);
    return;
  }
  sendJson(res, 200, jobView(snapshot));
}

/** Public JSON view of a job. The image bytes are served separately. */
function jobView(snapshot: JobSnapshot): object {
  return {
    id: snapshot.id,
    state: snapshot.state,
    completedPasses: snapshot.completedPasses,
    passes: snapshot.request.passes,
    hasImage: snapshot.png !== undefined,
    error: snapshot.error?.slice(0, MAX_MESSAGE_LENGTH),
    request: snapshot.request,
  };
}

/** Sends the latest PNG of a job. */
function sendImage(res: ServerResponse, jobs: JobManager, id: string): void {
  const snapshot = jobs.get(id);
  if (snapshot === undefined) {
    sendError(res, 404, NO_JOB_MESSAGE);
    return;
  }
  const { png } = snapshot;
  if (png === undefined) {
    sendError(res, 404, "job has no image yet");
    return;
  }
  res.writeHead(200, {
    ...API_HEADERS,
    "content-type": "image/png",
    "content-length": png.length,
  });
  res.end(png);
}

/**
 * Opens a Server-Sent Events stream for a job. Events are written as they
 * arrive; the stream ends after the terminal event, or when the client leaves.
 * Subscription errors are answered before any stream header is written.
 */
function openEventStream(res: ServerResponse, jobs: JobManager, id: string): void {
  let unsubscribe: () => void;
  try {
    unsubscribe = jobs.subscribe(id, (event: JobEvent) => {
      res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      if (event.type !== "pass") {
        res.end();
      }
    });
  } catch (error) {
    sendFailure(res, error);
    return;
  }
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-store",
    connection: "keep-alive",
  });
  res.write(`retry: ${SSE_RETRY_MS}\n\n`);
  const heartbeat = setInterval(() => {
    res.write(": heartbeat\n\n");
  }, HEARTBEAT_INTERVAL_MS);
  res.on("close", () => {
    clearInterval(heartbeat);
    unsubscribe();
  });
}

/** Serves a file from the viewer directory, or 404 JSON when there is none. */
async function handleStatic(
  req: IncomingMessage,
  res: ServerResponse,
  webRoot: string,
  pathname: string,
): Promise<void> {
  if (!isGetOrHead(req.method ?? "")) {
    sendMethodNotAllowed(res, "GET, HEAD");
    return;
  }
  const file = await loadStaticFile(webRoot, pathname);
  if (file === undefined) {
    sendError(res, 404, "not found");
    return;
  }
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    "content-type": file.contentType,
    "content-length": file.body.length,
    "cache-control": "no-cache",
  });
  res.end(file.body);
}

/**
 * Reads a request body of at most {@link MAX_BODY_BYTES} bytes and parses it
 * as JSON. The size is bounded before parsing; a declared length over the
 * limit is refused without reading the body.
 *
 * @throws {BodyTooLargeError} when the body is over the limit.
 * @throws {BodyNotJsonError} when the body is not valid JSON.
 */
async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const declared = req.headers["content-length"];
  if (declared !== undefined && Number(declared) > MAX_BODY_BYTES) {
    throw new BodyTooLargeError();
  }
  const text = await readBoundedBody(req, MAX_BODY_BYTES);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new BodyNotJsonError();
  }
}

/**
 * Collects the body as UTF-8 text. Stops as soon as the body exceeds `limit`
 * bytes, and then leaves the rest unread.
 */
function readBoundedBody(req: IncomingMessage, limit: number): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        req.pause();
        reject(new BodyTooLargeError());
        return;
      }
      chunks.push(chunk);
    });
    req.once("end", () => {
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.once("close", () => {
      reject(new Error("request closed before the body was received"));
    });
    req.once("error", reject);
  });
}

/** Maps an error from a handler to its HTTP response. */
function sendFailure(res: ServerResponse, error: unknown): void {
  if (error instanceof BodyTooLargeError) {
    sendError(res, 413, `request body must not exceed ${MAX_BODY_BYTES} bytes`, {
      connection: "close",
    });
  } else if (error instanceof BodyNotJsonError) {
    sendError(res, 400, "request body must be a JSON document");
  } else if (error instanceof JobRequestError) {
    sendError(res, 400, error.message);
  } else if (error instanceof JobLimitError) {
    sendError(res, 429, error.message);
  } else if (error instanceof JobNotFoundError) {
    sendError(res, 404, error.message);
  } else {
    failInternal(res);
  }
}

/** Answers 500, or ends the connection when the response has already started. */
function failInternal(res: ServerResponse): void {
  if (res.headersSent) {
    res.destroy();
  } else {
    sendError(res, 500, "internal error");
  }
}

/** Sends a JSON body with the API headers. */
function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: OutgoingHttpHeaders = {},
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    ...API_HEADERS,
    ...headers,
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

/** Sends `{ error }` with the given status. The message is truncated to a fixed length. */
function sendError(
  res: ServerResponse,
  status: number,
  message: string,
  headers?: OutgoingHttpHeaders,
): void {
  sendJson(res, status, { error: message.slice(0, MAX_MESSAGE_LENGTH) }, headers);
}

/** Answers 405 and lists the allowed methods. */
function sendMethodNotAllowed(res: ServerResponse, allow: string): void {
  sendError(res, 405, "method not allowed", { allow });
}

/** Checks whether a method is `GET` or `HEAD`. */
function isGetOrHead(method: string): boolean {
  return method === "GET" || method === "HEAD";
}

/** Checks whether a `content-type` header names `application/json`, ignoring parameters and case. */
function isJsonContentType(header: string | undefined): boolean {
  const mediaType = header?.split(";", 1)[0]?.trim().toLowerCase();
  return mediaType === JSON_MEDIA_TYPE;
}
