import { parentPort } from "node:worker_threads";

// Answers every task with an error reply whose message is longer than the API allows.
parentPort.on("message", () => {
  parentPort.postMessage({ type: "error", message: "x".repeat(400) });
});
