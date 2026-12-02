import process from "node:process";
import { parentPort } from "node:worker_threads";

// Exits on every task, to exercise the retry-then-fail path of the pool.
parentPort.on("message", () => {
  process.exit(1);
});
