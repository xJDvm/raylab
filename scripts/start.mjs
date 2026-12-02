// Production runner. Starts the render server compiled by `npm run build`, which
// also serves the built viewer. The server reads RAYLAB_HOST and RAYLAB_PORT from
// the environment. SIGINT and SIGTERM are forwarded to it, and its exit status
// becomes the status of this run.
import { spawn } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverEntry = path.join(root, "packages", "server", "dist", "main.js");

const server = spawn(process.execPath, [serverEntry], { cwd: root, stdio: "inherit" });

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    server.kill(signal);
  });
}

server.on("exit", (code) => {
  process.exitCode = code ?? 1;
});
