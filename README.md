# raylab

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A physically based path tracer written from scratch in TypeScript, rendering on worker threads and streaming the image to the browser pass by pass over Server-Sent Events.

## Why it is interesting

Path tracing is a small problem with many sharp edges. This project implements the parts that usually come from a library, so every one of them can be checked:

- **Ray/scene intersection** with a bounding volume hierarchy built by binned surface area heuristic (12 bins, leaves of at most 4 primitives). The BVH is property-tested against brute force: it must return the same closest hit.
- **Monte Carlo materials and lights** (Lambertian, metal with fuzz, glass with Schlick Fresnel, emissive area lights with next-event estimation) with checks that no energy is created and that scattered directions stay on the correct side of the surface.
- **Determinism.** A render is a pure function of `(scene, settings, seed)`. The output does not depend on worker count or tile order (see [Determinism](#determinism)).
- **A server with hard limits**: resolution, samples, concurrent jobs, wall-clock time and listener count are all bounded, so a request cannot turn the server into an unbounded CPU job.

The core has no runtime dependencies. The HTTP server uses `node:http` and a `worker_threads` pool; the PNG encoder uses `node:zlib`.

## Screenshots

| Cornell box (`cornell`) | Sphere field (`spheres`) |
| --- | --- |
| ![Cornell box rendered by raylab](docs/cornell.png) | ![Sphere field rendered by raylab](docs/spheres.png) |

Both images are captures of a 320 × 240 canvas, shown at a larger size. They use 4 passes of 4 samples per pixel (16 samples per pixel in total), the settings fixed in `e2e/screenshots.spec.ts`. The Cornell box is still visibly noisy at that count; more passes reduce it.

## Architecture

```
 Browser: packages/web (Vite, TypeScript)
   |  POST /api/jobs                   scene, size, samples, passes, seed
   |  GET  /api/jobs/:id/events        SSE: pass | done | error | cancelled
   |  GET  /api/jobs/:id/image.png     latest pass as PNG
   v
 Server: packages/server (node:http, no framework)
   JobManager --- tile queue (32 x 32 tiles per pass) ---> WorkerPool (worker_threads)
        ^                                                       |
        |  per-tile Float32Array sums                           v
   Accumulator <------------------------------------ packages/core (zero runtime deps)
        |                                              math, RNG, BVH, materials,
        v                                              integrator, tile renderer
   ACES-fit tone map + sRGB -> PNG encoder
```

| Package | Role |
| --- | --- |
| `packages/core` | Vectors, rays, shapes, BVH, camera, materials, integrator, tile renderer, scenes, scene validation. Pure functions; runs in Node and in workers. |
| `packages/server` | Configuration, worker pool, job manager, HTTP routes, SSE stream, PNG encoder, static file serving. |
| `packages/web` | Scene and settings form, progressive `<canvas>`, pass counter, per-pass noise chart. |
| `e2e/` | Playwright specs that drive the viewer in Chromium. |
| `scripts/` | `start.mjs` (production), `dev.mjs` (server + Vite), `bench.mjs` (BVH benchmark). |

## Determinism

Two invariants keep renders reproducible:

- **R1 (random streams).** Every pixel sample draws from its own counter-based stream, seeded by `hash32(seed, x, y, pass)`. The stream for a pixel depends only on the seed, the pixel coordinates and the pass index. It does not depend on which worker rendered it or when. The generator is a 32-bit integer mixer (`lowbias32` finaliser), so it runs with `Math.imul` and no 64-bit arithmetic. Tests in `packages/core/test/rng.test.ts` check R1.
- **D1 (tile independence).** Rendering an image with any tile size and in any tile order gives bit-identical accumulated sums. Tiles are only a scheduling unit. `packages/core/test/render.test.ts` checks this with tile sizes 5 and 8 in shuffled orders.

As a consequence, the same request (same scene, size, settings and seed) produces the same PNG bytes, which the server integration tests verify.

## Getting started

Requirements: Node.js 22 or newer and npm.

```bash
git clone https://github.com/xJDvm/raylab.git
cd raylab
npm ci
npm run build
npm start
```

Open <http://127.0.0.1:8790/> and press **Render**.

For development, with the Vite dev server (hot reload for the viewer, `/api` proxied to the render server):

```bash
npm run dev
```

Then open <http://127.0.0.1:5173/>.

## Usage

### Viewer

Pick a scene, a size (320 × 240, 480 × 360 or 640 × 480), samples per pass, number of passes and a seed. Each pass updates the canvas and the progress line (`pass n/N · spp · ms`). The noise chart shows the estimated change between consecutive passes on a logarithmic scale. **Cancel** stops the job, and **Download PNG** saves the latest pass.

### HTTP API

```bash
# Start a small job (the server accepts built-in scene ids only: cornell, spheres, bvh-stress)
curl -s -X POST http://127.0.0.1:8790/api/jobs \
  -H 'content-type: application/json' \
  -d '{"scene":"spheres","width":160,"height":120,"samplesPerPass":2,"passes":2,"maxDepth":6,"seed":1}'
# {"id":"3b054292-74f9-445e-b010-be834bac2d6e"}

# Follow progress (Server-Sent Events); the stream ends with "done", "error" or "cancelled"
curl -s -N http://127.0.0.1:8790/api/jobs/<id>/events

# Latest pass as PNG
curl -s -o render.png http://127.0.0.1:8790/api/jobs/<id>/image.png

# Cancel
curl -s -X DELETE http://127.0.0.1:8790/api/jobs/<id>
```

Other routes: `GET /healthz`, `GET /api/scenes`, `GET /api/jobs/:id`. JSON responses are sent with `cache-control: no-store`; unknown API routes return 404 JSON.

### Configuration

The server reads these environment variables at startup. Invalid values stop the server with an error that names the variable.

| Variable | Default | Meaning |
| --- | --- | --- |
| `RAYLAB_HOST` | `127.0.0.1` | Interface to bind. |
| `RAYLAB_PORT` | `8790` | TCP port, 1 to 65535. |
| `RAYLAB_WORKERS` | `min(4, available CPUs - 1)`, at least 1 | Render worker threads, 1 to 64. |
| `RAYLAB_MAX_JOBS` | `2` | Concurrently running jobs, 1 to 64. Further requests get 429. |
| `RAYLAB_MAX_PIXELS` | `307200` (640 × 480) | Largest accepted `width × height`. |
| `RAYLAB_MAX_SPP_TOTAL` | `1024` | Largest accepted `samplesPerPass × passes`. |
| `RAYLAB_JOB_TIMEOUT_MS` | `120000` | Wall-clock limit of one job, 1 000 to 3 600 000 ms. |

> **Warning.** The default bind address is loopback. Setting `RAYLAB_HOST=0.0.0.0` exposes the server on the network. It has no authentication, and any client can start CPU-heavy render jobs on your machine. Only do this on a trusted network, or behind a reverse proxy that adds authentication.

## Testing

```bash
npm ci
npm run build      # the tests load the compiled packages (bench and server tests)
npm run typecheck
npm run lint
npm test           # Vitest: core, server and web packages
npm run e2e        # Playwright: drives the viewer in Chromium
npm run bench      # BVH vs brute force on the bvh-stress scene
```

- **Unit tests (Vitest)**: vector math, AABB slab edge cases (axis-parallel rays, rays starting inside a box), every shape, the PNG CRC-32 check value, the configuration parser, the protocol and HTTP limits, and the web helpers.
- **Property tests (fast-check)**: BVH against brute force, material energy and direction invariants, render determinism (R1 and D1), and the scene validator, which must reject arbitrary JSON only with its own error type.
- **Server integration tests**: a real server with two workers, a small render over HTTP and SSE, the same seed twice giving identical PNG bytes, the 400, 413 and 429 responses, cancel, and recovery after a worker crash.
- **End-to-end (Playwright)**: renders `cornell` through all passes in the viewer, checks that the canvas is not uniform and that the noise chart has the expected points, and checks that cancel works. The e2e suite needs a Chromium browser. Install the one managed by Playwright (`npx playwright install chromium`), or point the `PW_CHROMIUM` environment variable at an existing binary. The e2e suite runs for minutes.

### Benchmark

`npm run bench` traces 10 000 primary rays through the `bvh-stress` scene (5 001 triangles) once by BVH and once by brute force, checks that both agree on every ray, and prints the timings. The BVH time is the best of three runs. It is the only benchmark in the repository; it does not measure full renders.

Measured on this machine (two runs, same command, `npm run bench` without `--quick`):

| Run | BVH build | BVH traverse (best of 3) | Brute force | Speed-up |
| --- | --- | --- | --- | --- |
| 1 | 12.10 ms | 58.60 ms (5.9 µs per ray) | 2 287.43 ms (228.7 µs per ray) | 39.0x |
| 2 | 19.71 ms | 61.27 ms (6.1 µs per ray) | 2 179.71 ms (218.0 µs per ray) | 35.6x |

Machine: Intel Xeon Processor @ 2.10 GHz (4 cores, 1 thread per core, KVM virtual machine, 4 logical CPUs as reported by `nproc`), Linux. Results on other machines will differ. The speed-up differed by about 9% between the two runs above. The BVH stats for this scene are 3 135 nodes, 1 568 leaves and depth 14.

## Limits

- **Built-in scenes only.** The server accepts the ids `cornell`, `spheres` and `bvh-stress`. The JSON scene format and its validator exist, but custom scenes are not exposed over HTTP yet.
- **No OBJ meshes or textures.** Materials are constant colours.
- **No denoiser.** Images converge by averaging samples. The noise chart is a convergence proxy (RMS change between consecutive pass means), not an error measurement.
- **No reference comparison.** There is no PSNR/SSIM comparison against a reference render yet, so image correctness is checked by the property and unit tests, not by a comparison with a known-good image.
- **Direct lighting only for area lights.** Light sampling uses next-event estimation for Lambertian surfaces. Multiple importance sampling is not implemented.
- **In-memory jobs.** Jobs and their images are kept in memory, expire 10 minutes after finishing, and at most 16 are kept. Restarting the server drops them.
- **Single machine.** There is no clustering, no authentication and no rate limiting beyond the concurrent job limit.
- **Benchmark scope.** The benchmark covers BVH vs brute force on one scene and one machine.

## Roadmap

- OBJ mesh loading, with the same size limits as the scene validator.
- Textures (checkerboard and image).
- A simple denoiser (à-trous wavelet filter with albedo and normal buffers).
- An image comparator (PSNR and SSIM) against reference renders.
- Multiple importance sampling.
- Docker image for running the server.

Design notes and invariants are in [`docs/DESIGN.md`](docs/DESIGN.md).

## License

MIT. See [LICENSE](LICENSE). Copyright (c) 2026 Juan Diego Valdés M.
