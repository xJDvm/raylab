import { parentPort } from "node:worker_threads";

// Answers every task with a tile of the wrong length, to exercise reply validation.
parentPort.on("message", (task) => {
  parentPort.postMessage({
    type: "tile",
    jobId: task.jobId,
    pass: task.pass,
    tile: task.tile,
    data: new Float32Array(1),
  });
});
