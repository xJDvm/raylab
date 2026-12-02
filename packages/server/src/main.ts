import process from "node:process";

import { loadConfig } from "./config.js";
import { createServer } from "./http.js";
import { JobManager } from "./jobs.js";

const config = loadConfig(process.env);
const jobs = new JobManager({ config, workerUrl: new URL("./worker.js", import.meta.url) });
const server = createServer(config, {
  jobs,
  webRoot: new URL("../../web/dist/", import.meta.url),
});

let stopping: Promise<void> | undefined;

/**
 * Stops the server, its jobs and its worker pool. The signal handlers are
 * registered with `process.once`, so after the first signal the default
 * behaviour is restored and a second signal ends the process at once.
 */
function shutdown(): void {
  stopping ??= server.close().catch(() => {
    process.exitCode = 1;
  });
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

try {
  const url = await server.listen();
  process.stdout.write(`raylab listening on ${url.href}\n`);
} catch (error) {
  process.exitCode = 1;
  await server.close();
  throw error;
}
