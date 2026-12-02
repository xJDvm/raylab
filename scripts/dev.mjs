// Development runner. Builds the core and server packages, then starts the render
// server and the Vite dev server, which proxies /api to the render server. Both
// stop on SIGINT or SIGTERM, and the render server's exit also ends the run.
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import process from "node:process";
import { clearTimeout, setTimeout } from "node:timers";
import { fileURLToPath } from "node:url";

import { createServer as createViteServer } from "vite";

/** Time a child process has to exit after SIGTERM before it is killed, in milliseconds. */
const STOP_GRACE_MS = 5000;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const webRoot = path.join(root, "packages", "web");
const serverEntry = path.join(root, "packages", "server", "dist", "main.js");

/**
 * Compiles core and server, which the render server runs from their `dist` folders.
 *
 * @throws {Error} when the build fails.
 */
function buildRenderServer() {
  const result = spawnSync(
    "npm",
    ["run", "build", "-w", "@raylab/core", "-w", "@raylab/server"],
    { cwd: root, stdio: "inherit" },
  );
  if (result.status !== 0) {
    throw new Error("build of the render server failed");
  }
}

/** Resolves with the signal name when the process receives SIGINT or SIGTERM. */
function stopRequested() {
  return new Promise((resolve) => {
    process.once("SIGINT", resolve);
    process.once("SIGTERM", resolve);
  });
}

/**
 * Ends a child process with SIGTERM, and with SIGKILL if it has not exited
 * after {@link STOP_GRACE_MS}.
 *
 * @param {import("node:child_process").ChildProcess} child
 */
async function stopChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  const exited = once(child, "exit");
  child.kill("SIGTERM");
  const timer = setTimeout(() => {
    child.kill("SIGKILL");
  }, STOP_GRACE_MS);
  await exited;
  clearTimeout(timer);
}

/**
 * Waits for `pending` for at most {@link STOP_GRACE_MS}. The timer keeps the
 * process alive meanwhile, so a close that never settles cannot end the run
 * before the render server has been stopped.
 *
 * @param {Promise<unknown> | undefined} pending
 */
async function waitForGrace(pending) {
  let timer;
  const grace = new Promise((resolve) => {
    timer = setTimeout(resolve, STOP_GRACE_MS);
  });
  await Promise.race([pending, grace]);
  clearTimeout(timer);
}

/** Starts both servers and waits until one of them is asked to stop or the render server exits. */
async function main() {
  buildRenderServer();
  const renderServer = spawn(process.execPath, [serverEntry], { cwd: root, stdio: "inherit" });
  let viteServer;
  try {
    viteServer = await createViteServer({ root: webRoot });
    await viteServer.listen();
    const [url = "http://127.0.0.1:5173/"] = viteServer.resolvedUrls?.local ?? [];
    process.stdout.write(`viewer: ${url}\n`);
    await Promise.race([stopRequested(), once(renderServer, "exit")]);
  } finally {
    await stopChild(renderServer);
    await waitForGrace(viteServer?.close());
  }
  process.exitCode = renderServer.exitCode ?? 0;
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
