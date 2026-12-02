import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/** The benchmark script at the repository root. */
const BENCH = fileURLToPath(new URL("../../../scripts/bench.mjs", import.meta.url));

/** Budget of the quick benchmark, in milliseconds, including process start-up. */
const QUICK_BUDGET_MS = 5000;

/**
 * Runs the benchmark script with `args`. The script loads the compiled
 * `@raylab/core` package, so `npm run build` must have run before the tests.
 */
function runBench(args: readonly string[]) {
  return spawnSync(process.execPath, [BENCH, ...args], { encoding: "utf8", timeout: 60_000 });
}

describe("bench script", () => {
  it("runs --quick in under 5 s and reports a verified speed-up", () => {
    const started = performance.now();
    const result = runBench(["--quick"]);
    const elapsed = performance.now() - started;

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/^bvh-stress: 5001 primitives, 1024 primary rays \(quick\)$/m);
    expect(result.stdout).toMatch(/^BVH stats:\s+\d+ nodes, \d+ leaves, depth \d+$/m);
    expect(result.stdout).toMatch(/^speed-up:\s+\d+\.\dx$/m);
    expect(result.stdout).toMatch(/BVH and brute force agree$/m);
    expect(elapsed).toBeLessThan(QUICK_BUDGET_MS);
  });

  it.each(["0", "-3", "1.5", "abc", "100001", ""])("rejects --rays %j with exit code 2", (value) => {
    const result = runBench([`--rays=${value}`]);

    expect(result.status).toBe(2);
    expect(result.stderr).toContain("--rays must be an integer in [1, 100000]");
    expect(result.stderr).toContain("usage:");
  });

  it("rejects unknown flags with exit code 2", () => {
    const result = runBench(["--slow"]);

    expect(result.status).toBe(2);
    expect(result.stderr).toContain("usage:");
  });

  it("honours --rays together with --quick", () => {
    const result = runBench(["--quick", "--rays", "16"]);

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/^bvh-stress: 5001 primitives, 16 primary rays \(quick\)$/m);
    expect(result.stdout).toMatch(/BVH and brute force agree$/m);
  });
});
