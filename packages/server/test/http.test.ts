import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { request as httpRequest, type IncomingHttpHeaders, type IncomingMessage } from "node:http";
import { once } from "node:events";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { loadConfig, type ServerConfig } from "../src/config.js";
import { MAX_BODY_BYTES, MAX_CONNECTIONS, createServer, type RenderServer } from "../src/http.js";
import { JobManager, MAX_LISTENERS_PER_JOB } from "../src/jobs.js";

/** Compiled worker; the tests run against `dist`, so `npm run build` must run first. */
const WORKER_URL = new URL("../dist/worker.js", import.meta.url);

/** Fixture worker that answers every task with an error message longer than the API allows. */
const ERROR_WORKER_URL = new URL("./fixtures/error-worker.mjs", import.meta.url);

/** Viewer directory of the real build, used by tests that do not depend on static files. */
const BUILT_WEB_ROOT = new URL("../../web/dist/", import.meta.url);

const HOST = "127.0.0.1";
const JSON_TYPE = "application/json";

/** Longest error message sent to a client, in characters. */
const MAX_ERROR_CHARS = 200;

/** Text of the file that the traversal tests try to reach from outside the viewer root. */
const SECRET = "outside-root-secret";

/** Signature that starts every PNG file. */
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Environment of the test server: two workers and one job at a time. */
const TEST_ENV = { RAYLAB_WORKERS: "2", RAYLAB_MAX_JOBS: "1" };

/** Valid request for an 8×6 image rendered in four passes. */
const REQUEST = {
  scene: "cornell",
  width: 8,
  height: 6,
  samplesPerPass: 1,
  passes: 4,
  maxDepth: 4,
  seed: 7,
};

/** Request that keeps a job running long enough to act on it. */
const LONG_REQUEST = { ...REQUEST, passes: 1024 };

/** Event names that end an event stream. */
const TERMINAL_EVENTS: ReadonlySet<string> = new Set(["done", "error", "cancelled"]);

/** Time between two polls of a job or a server, in milliseconds. */
const POLL_MS = 20;

/** Longest time a test waits for an asynchronous condition, in milliseconds. */
const WAIT_MS = 10_000;

/** Options of {@link start}. */
interface StartOptions {
  readonly webRoot?: URL;
  readonly workerUrl?: URL;
}

/** A running test server and the job manager that it owns. */
interface Harness {
  readonly base: URL;
  readonly jobs: JobManager;
  readonly server: RenderServer;
}

/** Job view returned by `GET /api/jobs/:id`. */
interface JobBody {
  readonly id: string;
  readonly state: string;
  readonly completedPasses: number;
  readonly hasImage: boolean;
  readonly error?: string;
}

/** Response of a raw request, read in full. */
interface RawResponse {
  readonly status: number;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

/** Server started by the current test; closed by `afterEach`. */
let server: RenderServer | undefined;

/** Sockets opened by the current test; destroyed by `afterEach`. */
const sockets: Socket[] = [];

/** Temporary directories created by the current test; removed by `afterEach`. */
const tempDirs: string[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) {
    socket.destroy();
  }
  await server?.close();
  server = undefined;
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/** Starts a server on an ephemeral loopback port, with the test environment and `overrides`. */
async function start(overrides: Partial<ServerConfig> = {}, options: StartOptions = {}): Promise<Harness> {
  const config: ServerConfig = { ...loadConfig(TEST_ENV), host: HOST, port: 0, ...overrides };
  const jobs = new JobManager({ config, workerUrl: options.workerUrl ?? WORKER_URL });
  const created = createServer(config, { jobs, webRoot: options.webRoot ?? BUILT_WEB_ROOT });
  server = created;
  const base = await created.listen();
  return { base, jobs, server: created };
}

/** Port of a server URL. */
function portOf(base: URL): number {
  return Number(base.port);
}

/** Resolves after `ms` milliseconds. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Polls `check` until it returns `true`, failing after {@link WAIT_MS}. */
async function waitUntil(check: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + WAIT_MS;
  while (!(await check())) {
    if (Date.now() > deadline) {
      throw new Error("condition was not met in time");
    }
    await sleep(POLL_MS);
  }
}

/** Sends `POST /api/jobs` with a JSON body; the content type defaults to `application/json`. */
function postJob(
  base: URL,
  body: string,
  contentType: string = JSON_TYPE,
): Promise<Response> {
  return fetch(new URL("/api/jobs", base), {
    method: "POST",
    headers: { "content-type": contentType },
    body,
  });
}

/** Creates a job and returns its identifier, failing unless the server answers 201. */
async function startJob(base: URL, request: unknown = REQUEST): Promise<string> {
  const response = await postJob(base, JSON.stringify(request));
  expect(response.status).toBe(201);
  const body = (await response.json()) as { id: string };
  return body.id;
}

/** Reads `GET /api/jobs/:id`. */
async function getJob(base: URL, id: string): Promise<JobBody> {
  const response = await fetch(new URL(`/api/jobs/${id}`, base));
  return (await response.json()) as JobBody;
}

/** Waits until the job reaches `state`, then returns its view. */
async function waitForState(base: URL, id: string, state: string): Promise<JobBody> {
  await waitUntil(async () => (await getJob(base, id)).state === state);
  return getJob(base, id);
}

/** Names of the events in SSE blocks, in order. */
function eventNames(blocks: readonly string[]): string[] {
  return blocks
    .map((block) => /^event: (.+)$/m.exec(block)?.[1])
    .filter((name): name is string => name !== undefined);
}

/**
 * Reads an event stream until a terminal event arrives or the server closes
 * the stream. Returns the status, the content type and the raw SSE blocks.
 */
async function readEvents(
  url: URL,
): Promise<{ status: number; contentType: string | null; blocks: string[] }> {
  const response = await fetch(url);
  const contentType = response.headers.get("content-type");
  if (response.body === null) {
    return { status: response.status, contentType, blocks: [] };
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const blocks: string[] = [];
  let pending = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    pending += decoder.decode(value, { stream: true });
    const parts = pending.split("\n\n");
    pending = parts.pop() ?? "";
    blocks.push(...parts);
    if (eventNames(blocks).some((name) => TERMINAL_EVENTS.has(name))) {
      break;
    }
  }
  await reader.cancel();
  return { status: response.status, contentType, blocks };
}

/** Collects a response in full. */
function collect(
  res: IncomingMessage,
  resolve: (response: RawResponse) => void,
  reject: (error: Error) => void,
): void {
  const chunks: Buffer[] = [];
  res.on("data", (chunk: Buffer) => {
    chunks.push(chunk);
  });
  res.once("end", () => {
    resolve({
      status: res.statusCode ?? 0,
      headers: res.headers,
      body: Buffer.concat(chunks).toString("utf8"),
    });
  });
  res.once("error", reject);
}

/**
 * Sends `GET` with the path exactly as written, so that dot segments and
 * encoded characters reach the server unchanged.
 */
function rawGet(port: number, requestPath: string): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: HOST, port, method: "GET", path: requestPath }, (res) => {
      collect(res, resolve, reject);
    });
    req.on("error", reject);
    req.end();
  });
}

/**
 * Sends a `POST /api/jobs` whose body the server is expected to refuse. The
 * request is ended only after the response arrives, so the server never closes
 * a socket that still has unread request data.
 */
function rawRefusedPost(
  port: number,
  headers: Record<string, string>,
  chunks: readonly Buffer[],
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: HOST, port, method: "POST", path: "/api/jobs", headers },
      (res) => {
        collect(
          res,
          (response) => {
            resolve(response);
            req.end();
          },
          reject,
        );
      },
    );
    req.on("error", reject);
    for (const chunk of chunks) {
      req.write(chunk);
    }
    req.flushHeaders();
  });
}

/** Opens a TCP connection that sends nothing, and keeps it for the test. */
async function openSocket(port: number): Promise<Socket> {
  const socket = connect({ host: HOST, port });
  socket.on("error", () => undefined);
  sockets.push(socket);
  await once(socket, "connect");
  return socket;
}

/**
 * Creates `<parent>/dist` holding an index page and a hidden file, plus a
 * secret file in `<parent>` that lies outside the viewer root.
 */
async function makeViewer(): Promise<{ parent: string; root: string }> {
  const parent = await mkdtemp(path.join(tmpdir(), "raylab-http-"));
  tempDirs.push(parent);
  const root = path.join(parent, "dist");
  await mkdir(root);
  await writeFile(path.join(root, "index.html"), "<!doctype html><title>viewer</title>");
  await writeFile(path.join(root, ".hidden.txt"), "hidden");
  await writeFile(path.join(parent, "package.json"), SECRET);
  return { parent, root };
}

/** `file:` URL of a directory, with the trailing separator that the server expects. */
function rootUrl(dir: string): URL {
  return pathToFileURL(`${dir}${path.sep}`);
}

describe("POST /api/jobs and job views", () => {
  it("creates a job, streams its passes and serves a valid PNG", async () => {
    const { base } = await start();
    const response = await postJob(base, JSON.stringify(REQUEST));
    expect(response.status).toBe(201);
    const { id } = (await response.json()) as { id: string };
    expect(response.headers.get("location")).toBe(`/api/jobs/${id}`);

    const stream = await readEvents(new URL(`/api/jobs/${id}/events`, base));
    expect(stream.status).toBe(200);
    expect(stream.contentType).toBe("text/event-stream; charset=utf-8");
    expect(stream.blocks[0]).toBe("retry: 2000");
    const names = eventNames(stream.blocks);
    expect(names).toContain("pass");
    expect(names.at(-1)).toBe("done");

    const image = await fetch(new URL(`/api/jobs/${id}/image.png`, base));
    expect(image.status).toBe(200);
    expect(image.headers.get("content-type")).toBe("image/png");
    const png = Buffer.from(await image.arrayBuffer());
    expect([...png.subarray(0, 8)]).toEqual(PNG_SIGNATURE);
    expect(png.readUInt32BE(8)).toBe(13);
    expect(png.toString("latin1", 12, 16)).toBe("IHDR");
    expect(png.readUInt32BE(16)).toBe(REQUEST.width);
    expect(png.readUInt32BE(20)).toBe(REQUEST.height);
    expect(png[24]).toBe(8);
    expect(png[25]).toBe(6);

    const job = await getJob(base, id);
    expect(job).toMatchObject({ state: "done", completedPasses: REQUEST.passes, hasImage: true });
  });

  it("accepts a JSON media type with parameters", async () => {
    const { base } = await start();
    const response = await postJob(base, JSON.stringify(REQUEST), "Application/JSON; charset=utf-8");
    expect(response.status).toBe(201);
  });

  it("accepts a body of exactly MAX_BODY_BYTES", async () => {
    const { base } = await start();
    const json = JSON.stringify(REQUEST);
    const padded = json + " ".repeat(MAX_BODY_BYTES - json.length);
    expect(Buffer.byteLength(padded)).toBe(MAX_BODY_BYTES);
    const response = await postJob(base, padded);
    expect(response.status).toBe(201);
  });

  it("refuses a request that is not sent as JSON with 415", async () => {
    const { base } = await start();
    const response = await postJob(base, JSON.stringify(REQUEST), "text/plain");
    expect(response.status).toBe(415);
    expect(await response.json()).toEqual({ error: "content-type must be application/json" });
  });

  it.each([
    ["a width of zero", JSON.stringify({ ...REQUEST, width: 0 }), "$.width:"],
    ["a fractional height", JSON.stringify({ ...REQUEST, height: 1.5 }), "$.height:"],
    ["a seed above 2^32 - 1", JSON.stringify({ ...REQUEST, seed: 2 ** 32 }), "$.seed:"],
    ["passes above the total sample budget", JSON.stringify({ ...REQUEST, passes: 1025 }), "$.passes:"],
    ["an unknown scene", JSON.stringify({ ...REQUEST, scene: "nope" }), "$.scene:"],
    ["an unknown field", JSON.stringify({ ...REQUEST, extra: 1 }), "$:"],
    ["a JSON array", "[]", "$:"],
  ])("answers 400 for %s", async (_name, body, prefix) => {
    const { base } = await start();
    const response = await postJob(base, body);
    expect(response.status).toBe(400);
    const error = ((await response.json()) as { error: string }).error;
    expect(error).toContain(prefix);
  });

  it("answers 400 for a body that is not valid JSON", async () => {
    const { base } = await start();
    const response = await postJob(base, "{");
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "request body must be a JSON document" });
  });

  it("refuses a declared Content-Length above 4 KiB without reading the body", async () => {
    const { base } = await start();
    const response = await rawRefusedPost(
      portOf(base),
      { "content-type": JSON_TYPE, "content-length": String(MAX_BODY_BYTES + 1) },
      [],
    );
    expect(response.status).toBe(413);
    expect(response.headers.connection).toBe("close");
    expect(JSON.parse(response.body)).toEqual({
      error: `request body must not exceed ${MAX_BODY_BYTES} bytes`,
    });
  });

  it("refuses a chunked body without Content-Length that exceeds 4 KiB", async () => {
    const { base } = await start();
    const chunks = Array.from({ length: 5 }, () => Buffer.alloc(1024, 0x20));
    const response = await rawRefusedPost(portOf(base), { "content-type": JSON_TYPE }, chunks);
    expect(response.status).toBe(413);
    expect(JSON.parse(response.body)).toEqual({
      error: `request body must not exceed ${MAX_BODY_BYTES} bytes`,
    });
  });

  it("answers 429 when maxJobs jobs are running", async () => {
    const { base } = await start({ maxJobs: 1 });
    await startJob(base, LONG_REQUEST);
    const response = await postJob(base, JSON.stringify(REQUEST));
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({ error: "at most 1 jobs may run at once" });
  });

  it("frees the job slot when the running job finishes", async () => {
    const { base } = await start({ maxJobs: 1 });
    const first = await startJob(base);
    await waitForState(base, first, "done");
    await startJob(base);
  });

  it("answers 429 to a listener beyond MAX_LISTENERS_PER_JOB and accepts the others", async () => {
    const { base } = await start();
    const id = await startJob(base, LONG_REQUEST);
    const streams: Response[] = [];
    try {
      for (let i = 0; i < MAX_LISTENERS_PER_JOB; i++) {
        const response = await fetch(new URL(`/api/jobs/${id}/events`, base));
        expect(response.status).toBe(200);
        streams.push(response);
      }
      const refused = await fetch(new URL(`/api/jobs/${id}/events`, base));
      expect(refused.status).toBe(429);
      expect(await refused.json()).toEqual({
        error: `a job accepts at most ${MAX_LISTENERS_PER_JOB} listeners`,
      });
    } finally {
      await Promise.all(streams.map((response) => response.body?.cancel()));
    }
  });

  it("cancels a running job with DELETE", async () => {
    const { base } = await start();
    const id = await startJob(base, LONG_REQUEST);
    const response = await fetch(new URL(`/api/jobs/${id}`, base), { method: "DELETE" });
    expect(response.status).toBe(200);
    expect(((await response.json()) as JobBody).state).toBe("cancelled");
    expect((await getJob(base, id)).state).toBe("cancelled");
  });

  it("marks a job that exceeds its time limit as error", async () => {
    const { base } = await start({ jobTimeoutMs: 1 });
    const id = await startJob(base, LONG_REQUEST);
    const job = await waitForState(base, id, "error");
    expect(job.error).toContain("time limit");
  });

  it("truncates the error message of a job to 200 characters", async () => {
    const { base } = await start({}, { workerUrl: ERROR_WORKER_URL });
    const id = await startJob(base);
    const job = await waitForState(base, id, "error");
    expect(job.error).toHaveLength(MAX_ERROR_CHARS);
    expect(job.hasImage).toBe(false);
  });

  it("answers 404 JSON for an unknown job", async () => {
    const { base } = await start();
    const response = await fetch(new URL("/api/jobs/00000000-0000-4000-8000-000000000000", base));
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(await response.json()).toEqual({ error: "no job has this identifier" });
  });
});

describe("HTTP routing and headers", () => {
  it("answers 404 JSON for an unknown API route", async () => {
    const { base } = await start();
    const response = await fetch(new URL("/api/unknown", base));
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(await response.json()).toEqual({ error: "not found" });
  });

  it.each([
    ["an identifier with a space", "/api/jobs/bad%20id", 404],
    ["events of an unknown job", "/api/jobs/unknown/events", 404],
  ])("answers %s with %i", async (_name, requestPath, status) => {
    const { base } = await start();
    const response = await fetch(new URL(requestPath, base));
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error: "no job has this identifier" });
  });

  it.each([
    ["PUT", "/api/jobs", "POST"],
    ["DELETE", "/api/scenes", "GET, HEAD"],
    ["POST", "/api/jobs/abc", "GET, HEAD, DELETE"],
    ["POST", "/api/jobs/abc/events", "GET"],
    ["POST", "/api/jobs/abc/image.png", "GET, HEAD"],
    ["PATCH", "/healthz", "GET, HEAD"],
  ])("answers 405 to %s %s with an Allow header", async (method, requestPath, allow) => {
    const { base } = await start();
    const response = await fetch(new URL(requestPath, base), { method });
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe(allow);
    expect(await response.json()).toEqual({ error: "method not allowed" });
  });

  it("sends the security headers with API responses", async () => {
    const { base } = await start();
    const response = await fetch(new URL("/healthz", base));
    expect(response.headers.get("content-security-policy")).toBe("default-src 'self'");
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("keeps at most MAX_CONNECTIONS sockets and closes the next one", async () => {
    const { base } = await start();
    const port = portOf(base);
    for (let i = 0; i < MAX_CONNECTIONS; i++) {
      await openSocket(port);
    }
    const extra = connect({ host: HOST, port });
    extra.on("error", () => undefined);
    sockets.push(extra);
    const closedByServer = await new Promise<boolean>((resolve) => {
      extra.once("data", () => {
        resolve(false);
      });
      extra.once("close", () => {
        resolve(true);
      });
    });
    expect(closedByServer).toBe(true);

    for (const socket of sockets.splice(0)) {
      socket.destroy();
    }
    await waitUntil(async () => {
      try {
        const response = await fetch(new URL("/healthz", base));
        return response.status === 200;
      } catch {
        return false;
      }
    });
  });
});

describe("static files", () => {
  it("serves index.html with the security headers", async () => {
    const { root } = await makeViewer();
    const { base } = await start({}, { webRoot: rootUrl(root) });
    const response = await fetch(new URL("/", base));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(response.headers.get("content-security-policy")).toBe("default-src 'self'");
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(await response.text()).toContain("viewer");
  });

  it("answers 404 JSON for a missing file and for a missing viewer directory", async () => {
    const { parent, root } = await makeViewer();
    const { base } = await start({}, { webRoot: rootUrl(root) });
    const missing = await fetch(new URL("/missing.js", base));
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "not found" });
    await server?.close();

    const absent = await start({}, { webRoot: rootUrl(path.join(parent, "absent")) });
    const response = await fetch(new URL("/", absent.base));
    expect(response.status).toBe(404);
  });

  it("answers 405 to POST on a static path", async () => {
    const { root } = await makeViewer();
    const { base } = await start({}, { webRoot: rootUrl(root) });
    const response = await fetch(new URL("/", base), { method: "POST" });
    expect(response.status).toBe(405);
  });

  it.each([
    "/../package.json",
    "/%2e%2e/package.json",
    "/%2e%2e%2fpackage.json",
    "/%2e%2e%5cpackage.json",
    "/%5c..%5cpackage.json",
    "/%5cpackage.json",
    "/index.html%00",
    "/%00",
    "/.hidden.txt",
    "/%2ehidden.txt",
  ])("never serves %s from outside the viewer root", async (requestPath) => {
    const { root } = await makeViewer();
    const { base } = await start({}, { webRoot: rootUrl(root) });
    const response = await rawGet(portOf(base), requestPath);
    expect(response.status).toBe(404);
    expect(response.body).not.toContain(SECRET);
  });

  it("does not follow symbolic links that point outside the viewer root", async () => {
    const { parent, root } = await makeViewer();
    await symlink(path.join(parent, "package.json"), path.join(root, "escape.json"));
    await symlink(parent, path.join(root, "up"));
    await symlink(path.join(parent, "absent.txt"), path.join(root, "broken.txt"));
    await symlink(path.join(root, "index.html"), path.join(root, "alias.html"));
    const { base } = await start({}, { webRoot: rootUrl(root) });

    for (const requestPath of ["/escape.json", "/up/package.json", "/broken.txt"]) {
      const response = await fetch(new URL(requestPath, base));
      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain(SECRET);
    }
    const inside = await fetch(new URL("/alias.html", base));
    expect(inside.status).toBe(200);
    expect(await inside.text()).toContain("viewer");
  });
});

describe("shutdown", () => {
  it("stops every worker thread and the listening socket on close", async () => {
    const { base, jobs, server: running } = await start();
    const id = await startJob(base);
    await waitForState(base, id, "done");
    expect(jobs.aliveWorkers).toBeGreaterThan(0);

    await running.close();
    expect(jobs.aliveWorkers).toBe(0);
    await expect(fetch(new URL("/healthz", base))).rejects.toThrow();
  });
});
