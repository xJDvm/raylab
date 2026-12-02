import { afterEach, describe, expect, it } from "vitest";

import { loadConfig } from "../src/config.js";
import { createServer, type RenderServer } from "../src/http.js";
import { JobManager } from "../src/jobs.js";

/** Compiled worker; the server only reads it, so no thread starts. Needs `npm run build`. */
const WORKER_URL = new URL("../dist/worker.js", import.meta.url);

/** Viewer directory; it may be absent, which the API must tolerate. */
const WEB_ROOT = new URL("../../web/dist/", import.meta.url);

describe("HTTP server smoke", () => {
  let server: RenderServer | undefined;

  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  /** Starts a server on an ephemeral loopback port and returns its base URL. */
  async function start(): Promise<URL> {
    const config = { ...loadConfig({}), host: "127.0.0.1", port: 0 };
    const jobs = new JobManager({ config, workerUrl: WORKER_URL });
    server = createServer(config, { jobs, webRoot: WEB_ROOT });
    return server.listen();
  }

  it("answers /healthz", async () => {
    const base = await start();
    const response = await fetch(new URL("/healthz", base));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ status: "ok" });
  });

  it("lists the built-in scene ids", async () => {
    const base = await start();
    const response = await fetch(new URL("/api/scenes", base));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { scenes: { id: string }[] };
    expect(body.scenes.map((scene) => scene.id)).toEqual(["cornell", "spheres", "bvh-stress"]);
  });
});
