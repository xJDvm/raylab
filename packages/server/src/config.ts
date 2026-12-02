import { availableParallelism } from "node:os";

/** Runtime configuration of the render server. */
export interface ServerConfig {
  /** Interface to bind, a host name or IP address. */
  readonly host: string;
  /** TCP port, an integer in `[1, 65535]`. */
  readonly port: number;
  /** Number of render worker threads, an integer in `[1, 64]`. */
  readonly workers: number;
  /** Maximum number of concurrently running jobs, an integer in `[1, 64]`. */
  readonly maxJobs: number;
  /** Largest accepted `width · height`, an integer in `[1, 16777216]`. */
  readonly maxPixels: number;
  /** Largest accepted total samples per pixel over all passes, in `[1, 1000000]`. */
  readonly maxSppTotal: number;
  /** Wall-clock limit of one job in milliseconds, an integer in `[1000, 3600000]`. */
  readonly jobTimeoutMs: number;
}

/** Environment variables as provided by `process.env`. */
export type Env = Readonly<Record<string, string | undefined>>;

/** Longest accepted raw value of a numeric variable; longer values are rejected unread. */
const MAX_NUMERIC_LENGTH = 32;

/** Longest accepted host name. */
const MAX_HOST_LENGTH = 253;

/** Longest raw value quoted verbatim in an error message. */
const MAX_SHOWN_LENGTH = 64;

const HOST_PATTERN = /^[A-Za-z0-9._:-]+$/;
const DECIMAL_PATTERN = /^[0-9]+$/;

/**
 * Reads the render server configuration from environment variables, applying
 * defaults for unset variables. Unknown variables are ignored.
 *
 * Variables: `RAYLAB_HOST` (`127.0.0.1`), `RAYLAB_PORT` (`8790`),
 * `RAYLAB_WORKERS` (`min(4, availableParallelism − 1)`, at least 1),
 * `RAYLAB_MAX_JOBS` (`2`), `RAYLAB_MAX_PIXELS` (`307200`),
 * `RAYLAB_MAX_SPP_TOTAL` (`1024`), `RAYLAB_JOB_TIMEOUT_MS` (`120000`).
 *
 * @param env the environment to read, typically `process.env`.
 * @returns a frozen configuration object.
 * @throws {RangeError} naming the variable when a value is malformed or out of
 *   range, e.g. `RAYLAB_WORKERS must be an integer in [1, 64], got "0"`.
 */
export function loadConfig(env: Env): ServerConfig {
  const defaultWorkers = Math.max(1, Math.min(4, availableParallelism() - 1));
  return Object.freeze({
    host: readHost(env, "RAYLAB_HOST", "127.0.0.1"),
    port: readInteger(env, "RAYLAB_PORT", 1, 65535, 8790),
    workers: readInteger(env, "RAYLAB_WORKERS", 1, 64, defaultWorkers),
    maxJobs: readInteger(env, "RAYLAB_MAX_JOBS", 1, 64, 2),
    maxPixels: readInteger(env, "RAYLAB_MAX_PIXELS", 1, 4096 * 4096, 640 * 480),
    maxSppTotal: readInteger(env, "RAYLAB_MAX_SPP_TOTAL", 1, 1_000_000, 1024),
    jobTimeoutMs: readInteger(env, "RAYLAB_JOB_TIMEOUT_MS", 1000, 3_600_000, 120_000),
  });
}

function readInteger(
  env: Env,
  name: string,
  min: number,
  max: number,
  fallback: number,
): number {
  const raw = env[name];
  if (raw === undefined) {
    return fallback;
  }
  const value = raw.length <= MAX_NUMERIC_LENGTH && DECIMAL_PATTERN.test(raw) ? Number(raw) : NaN;
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new RangeError(
      `${name} must be an integer in [${min}, ${max}], got ${describe(raw)}`,
    );
  }
  return value;
}

function readHost(env: Env, name: string, fallback: string): string {
  const raw = env[name];
  if (raw === undefined) {
    return fallback;
  }
  if (raw.length > MAX_HOST_LENGTH || !HOST_PATTERN.test(raw)) {
    throw new RangeError(
      `${name} must be a host name or IP address (letters, digits, ".", ":", "-", "_"), got ${describe(raw)}`,
    );
  }
  return raw;
}

/** Quotes a raw value for an error message, eliding values too long to show. */
function describe(raw: string): string {
  return raw.length > MAX_SHOWN_LENGTH ? "a value that is too long" : JSON.stringify(raw);
}
