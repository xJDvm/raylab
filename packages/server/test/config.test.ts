import { availableParallelism } from "node:os";

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { loadConfig } from "../src/index.js";

const defaultWorkers = Math.max(1, Math.min(4, availableParallelism() - 1));

describe("loadConfig", () => {
  it("applies the documented defaults for an empty environment", () => {
    expect(loadConfig({})).toEqual({
      host: "127.0.0.1",
      port: 8790,
      workers: defaultWorkers,
      maxJobs: 2,
      maxPixels: 640 * 480,
      maxSppTotal: 1024,
      jobTimeoutMs: 120_000,
    });
  });

  it("returns a frozen object", () => {
    expect(Object.isFrozen(loadConfig({}))).toBe(true);
  });

  it("ignores unrelated variables", () => {
    expect(loadConfig({ PATH: "/usr/bin", HOME: "x" })).toEqual(loadConfig({}));
  });

  it("reads every variable", () => {
    const config = loadConfig({
      RAYLAB_HOST: "0.0.0.0",
      RAYLAB_PORT: "9000",
      RAYLAB_WORKERS: "3",
      RAYLAB_MAX_JOBS: "5",
      RAYLAB_MAX_PIXELS: "1000",
      RAYLAB_MAX_SPP_TOTAL: "64",
      RAYLAB_JOB_TIMEOUT_MS: "5000",
    });
    expect(config).toEqual({
      host: "0.0.0.0",
      port: 9000,
      workers: 3,
      maxJobs: 5,
      maxPixels: 1000,
      maxSppTotal: 64,
      jobTimeoutMs: 5000,
    });
  });

  it("accepts IPv6 literals and host names", () => {
    expect(loadConfig({ RAYLAB_HOST: "::1" }).host).toBe("::1");
    expect(loadConfig({ RAYLAB_HOST: "localhost" }).host).toBe("localhost");
  });

  it("accepts the bounds of every integer variable", () => {
    const low = loadConfig({
      RAYLAB_PORT: "1",
      RAYLAB_WORKERS: "1",
      RAYLAB_MAX_JOBS: "1",
      RAYLAB_MAX_PIXELS: "1",
      RAYLAB_MAX_SPP_TOTAL: "1",
      RAYLAB_JOB_TIMEOUT_MS: "1000",
    });
    expect(low).toMatchObject({ port: 1, workers: 1, maxJobs: 1, maxPixels: 1, maxSppTotal: 1, jobTimeoutMs: 1000 });
    const high = loadConfig({
      RAYLAB_PORT: "65535",
      RAYLAB_WORKERS: "64",
      RAYLAB_MAX_JOBS: "64",
      RAYLAB_MAX_PIXELS: "16777216",
      RAYLAB_MAX_SPP_TOTAL: "1000000",
      RAYLAB_JOB_TIMEOUT_MS: "3600000",
    });
    expect(high).toMatchObject({
      port: 65535,
      workers: 64,
      maxJobs: 64,
      maxPixels: 16777216,
      maxSppTotal: 1_000_000,
      jobTimeoutMs: 3_600_000,
    });
  });

  it.each([
    ["RAYLAB_WORKERS", "0"],
    ["RAYLAB_WORKERS", "abc"],
    ["RAYLAB_WORKERS", "65"],
    ["RAYLAB_WORKERS", "-1"],
    ["RAYLAB_WORKERS", "1.5"],
    ["RAYLAB_WORKERS", "1e2"],
    ["RAYLAB_WORKERS", " 2"],
    ["RAYLAB_WORKERS", ""],
    ["RAYLAB_WORKERS", "0x10"],
    ["RAYLAB_PORT", "0"],
    ["RAYLAB_PORT", "65536"],
    ["RAYLAB_MAX_JOBS", "0"],
    ["RAYLAB_MAX_PIXELS", "16777217"],
    ["RAYLAB_MAX_SPP_TOTAL", "1000001"],
    ["RAYLAB_JOB_TIMEOUT_MS", "999"],
    ["RAYLAB_JOB_TIMEOUT_MS", "3600001"],
    ["RAYLAB_PORT", "9".repeat(40)],
    ["RAYLAB_PORT", "9007199254740993"],
  ])("rejects %s=%j with an error naming the variable", (name, value) => {
    expect(() => loadConfig({ [name]: value })).toThrow(RangeError);
    expect(() => loadConfig({ [name]: value })).toThrow(new RegExp(name));
  });

  it("rejects an invalid host with an error naming the variable", () => {
    expect(() => loadConfig({ RAYLAB_HOST: "" })).toThrow(/RAYLAB_HOST/);
    expect(() => loadConfig({ RAYLAB_HOST: "bad host" })).toThrow(/RAYLAB_HOST/);
    expect(() => loadConfig({ RAYLAB_HOST: "a/b" })).toThrow(/RAYLAB_HOST/);
    expect(() => loadConfig({ RAYLAB_HOST: "h".repeat(254) })).toThrow(/RAYLAB_HOST/);
  });

  it("does not echo very long values in the error message", () => {
    expect(() => loadConfig({ RAYLAB_WORKERS: "x".repeat(10_000) })).toThrow(
      /RAYLAB_WORKERS must be an integer in \[1, 64\], got a value that is too long/,
    );
  });

  it("accepts every integer in range and rejects everything else", () => {
    fc.assert(
      fc.property(fc.integer({ min: -1000, max: 1000 }), (value) => {
        const env = { RAYLAB_MAX_JOBS: String(value) };
        if (value >= 1 && value <= 64) {
          expect(loadConfig(env).maxJobs).toBe(value);
        } else {
          expect(() => loadConfig(env)).toThrow(RangeError);
        }
      }),
    );
  });

  it("never throws anything but RangeError on arbitrary strings", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 80 }), (value) => {
        try {
          loadConfig({ RAYLAB_PORT: value });
        } catch (error) {
          expect(error).toBeInstanceOf(RangeError);
        }
      }),
    );
  });
});
