# raylab — design

## 1. Problem and why it is interesting
`raylab` is a physically based **path tracer written from scratch** in TypeScript, with a small
HTTP server that renders scenes on a pool of `worker_threads` and streams the image to the browser
**progressively over Server-Sent Events**. Nothing is borrowed: vector math, ray/primitive
intersection, a **bounding volume hierarchy (SAH binned build)**, Monte Carlo materials and the
tile scheduler are all in-repo, with zero runtime dependencies in the core.

What it shows a senior reviewer:
- **Numerics done carefully**: robust intersection (epsilon offsets, Möller–Trumbore), energy
  conserving materials checked with property tests, NaN/Inf guards on every accumulated sample.
- **Determinism**: a render is a pure function of `(scene, settings, seed)`. Each pixel sample uses
  its own counter-based PRNG stream keyed by `(seed, x, y, pass)`, so the output is **bit-identical
  regardless of worker count or tile order**. This is tested.
- **Measurable acceleration structure**: BVH vs. brute force benchmark with real numbers.
- **A server with hard limits** (resolution, samples, concurrent jobs, wall-clock) that cannot be
  turned into a CPU-exhaustion toy, and a viewer that shows the image converge pass by pass with a
  noise estimate per pass.

## 2. Scope for night 1 (MVP)
- `@raylab/core`: `Vec3`, `Ray`, PRNG, camera, sphere/plane/triangle, AABB, BVH, materials
  (lambertian, metal with fuzz, dielectric with Schlick), emissive area lights (emissive spheres and
  quads made of 2 triangles), next-event estimation for area lights, Russian roulette, tile renderer,
  tone mapping (ACES-fit approx.) + sRGB, built-in scenes, scene JSON validation, noise estimator.
- `@raylab/server`: `node:http` (no framework), worker pool, job manager, SSE stream, PNG encoder
  (own, using `node:zlib` deflate + own CRC32), limits.
- `@raylab/web`: vanilla TS + Vite, scene picker, settings, progressive `<canvas>`, pass counter,
  noise chart (inline SVG), cancel, download PNG.
- e2e (Playwright), screenshots in README, BVH benchmark, CI (Node 22 and 24).

### Later nights
OBJ meshes (with limits), textures (checker/image), simple denoiser (à-trous with albedo/normal
buffers), image comparator (PSNR/SSIM) against a reference render, multiple importance sampling,
Docker.

## 3. Architecture

```
packages/
  core/    zero runtime deps; pure functions, runs in Node and workers
  server/  node:http + worker_threads; depends on @raylab/core
  web/     Vite + vanilla TS viewer; talks to server via fetch + EventSource
e2e/       Playwright specs
scripts/   dev.mjs (start server + vite), screenshot helpers
```

### 3.1 Math (`core/src/vec3.ts`, `ray.ts`)
- `Vec3` as an immutable class `{x,y,z}` with `add sub mul scale dot cross length normalize
  reflect refract(n, etaRatio): Vec3 | null`, plus free helpers for hot loops. Keep allocation
  modest; correctness first, optimise only with the benchmark.
- `Ray { origin, dir, tMin, tMax }`; `at(t)`.
- `EPS = 1e-4` for self-intersection offset; documented in one place.

### 3.2 Random numbers (`core/src/rng.ts`)
- `hash32(a, b, c, d): number` (a well-known integer mixer such as the PCG/`lowbias32` style
  finaliser; deterministic, 32-bit via `Math.imul`).
- `class Rng` — xorshift128 or PCG32-in-32-bit-ops seeded from `hash32(seed, x, y, pass)`;
  `next(): number` in `[0, 1)` (never returns 1). Seed `0` must still produce a non-zero state.
- Invariant **R1**: the stream for a pixel depends only on `(seed, x, y, pass)`.

### 3.3 Geometry and intersection (`core/src/shapes.ts`, `aabb.ts`)
- `Hit { t, point, normal (unit, facing against ray), frontFace, materialId, primId }`.
- `Sphere(center, radius, materialId)`, `Plane(point, normal, materialId)` (infinite; kept outside
  the BVH), `Triangle(a, b, c, materialId)` using Möller–Trumbore with determinant epsilon.
- `AABB { min, max }`, `union`, `surfaceArea`, `hit(ray, tMin, tMax)` slab test using precomputed
  inverse direction (handles ±0 and Infinity; no NaN on axis-aligned rays).
- Invariants: **G1** a returned `t` is within `(tMin, tMax)` and `ray.at(t)` lies on the surface
  within `1e-6·scale`; **G2** a primitive hit implies its AABB is hit with `t' ≤ t`.

### 3.4 BVH (`core/src/bvh.ts`)
- Flattened array of nodes (`Float64Array` bounds + `Int32Array` child/prim offsets), built with
  **binned SAH (12 bins)**, leaf size ≤ 4, max depth 64, iterative traversal with an explicit stack
  and near-child-first ordering.
- `buildBvh(prims): Bvh`, `intersect(bvh, ray): Hit | null`, `stats(bvh)` (nodes, leaves, depth).
- Invariant **B1**: `intersect(bvh, ray)` returns the same closest `t` (and `primId` on ties broken
  by lowest id) as brute force over all primitives. Property-tested with random scenes and rays.

### 3.5 Camera (`core/src/camera.ts`)
- Look-at camera: `from, at, up, vfovDeg, aperture, focusDist`, `aspect`. `ray(u, v, rng)`.
- Thin-lens depth of field when `aperture > 0`.

### 3.6 Materials and lights (`core/src/material.ts`)
- Tagged union: `{kind:'lambert', albedo}`, `{kind:'metal', albedo, fuzz∈[0,1]}`,
  `{kind:'glass', ior}`, `{kind:'emissive', radiance}`.
- `scatter(material, rayIn, hit, rng): {attenuation, ray} | null` (cosine-weighted hemisphere for
  lambert; reflect + fuzz for metal; Schlick reflect/refract for glass, handles total internal
  reflection).
- Invariants: **M1** albedo components in `[0,1]` ⇒ attenuation components in `[0,1]` (energy
  never created); **M2** scattered directions are unit length and on the correct hemisphere
  (lambert/metal above the surface; glass may cross).
- Lights: list of emissive primitives with area; `sampleLight(rng, point)` uniform on light area,
  PDF in solid angle. Next-event estimation for lambert surfaces; when a camera/specular path hits
  an emitter directly count it, when a lambert bounce hits it do not (avoid double counting).

### 3.7 Integrator (`core/src/integrator.ts`)
- `radiance(scene, ray, rng, maxDepth): Vec3` iterative path tracing, Russian roulette after depth
  3, sky colour from scene (`background` constant or a simple gradient).
- Every sample is clamped (`maxSampleLuminance`, default 20) and NaN/Inf samples are dropped and
  counted (`invalidSamples` in stats). Invariant **I1**: output is finite and ≥ 0.

### 3.8 Tile renderer and accumulation (`core/src/render.ts`, `image.ts`)
- `Settings { width, height, samplesPerPass, passes, maxDepth, seed }`.
- `renderTile(scene, settings, tile {x0,y0,w,h}, pass): Float32Array` (linear RGB sums for that
  pass). Pure; uses R1 streams so the result is independent of tile shape.
- `Accumulator` holds linear sums + sample count; `toRgba8(exposure)` applies ACES-fit tone map and
  sRGB OETF.
- `noiseEstimate(prevMean, currMean)`: RMS difference of luminance between consecutive pass means
  (cheap convergence proxy shown in the viewer).
- Invariant **D1**: rendering a full image with any tile size / tile order gives bit-identical
  `Float32Array` sums.

### 3.9 Scenes (`core/src/scenes.ts`, `scene-schema.ts`)
- Built-ins: `cornell` (Cornell-style box with area light, a glass and a metal sphere),
  `spheres` (random field of spheres from a seed, ~200 spheres), `bvh-stress` (≈5 000 triangles of
  a procedurally generated terrain/icosphere, to make the BVH matter).
- `parseScene(json: unknown): Scene` with strict validation: finite numbers, unit ranges for albedo
  and fuzz, `ior ∈ [1, 3]`, radiance ≤ 1000, limits: ≤ 10 000 primitives, ≤ 64 materials,
  ≤ 256 lights. Errors carry a JSON path. The server accepts **built-in scene ids only** on night 1
  (custom JSON scenes are a later night), but the validator exists and is fuzzed.

### 3.10 Server (`server/src`)
- `config.ts` `loadConfig(env)`: `RAYLAB_HOST` (default `127.0.0.1`), `RAYLAB_PORT` (8790),
  `RAYLAB_WORKERS` (default `min(4, availableParallelism-1)`, ≥1), `RAYLAB_MAX_JOBS` (2),
  `RAYLAB_MAX_PIXELS` (640·480), `RAYLAB_MAX_SPP_TOTAL` (1024), `RAYLAB_JOB_TIMEOUT_MS` (120 000).
- `pool.ts` `WorkerPool`: fixed workers running `worker.ts`; messages are plain structured clones
  `{jobId, pass, tile}` → `{jobId, pass, tile, data: Float32Array}` (transferable). Validates every
  message shape on both sides; a crashed worker is replaced and its tile re-queued once, then the
  job fails.
- `jobs.ts` `JobManager`: `create(sceneId, settings) → jobId` (random UUID), per pass enqueue all
  tiles (32×32), accumulate, after each pass emit `{type:'pass', pass, spp, noise, ms}` and a PNG
  (data URL is too big — emit `pass` events and let the client fetch `/jobs/:id/image.png?pass=n`;
  only the latest image is kept). `cancel(id)`. Jobs expire 10 min after finishing (max 16 kept).
- `png.ts`: RGBA8 PNG encoder (IHDR, IDAT via `zlib.deflateSync`, IEND, own CRC32 table).
  Round-trip tested by decoding with `zlib.inflateSync` in the tests.
- `http.ts` routes (all JSON responses with `content-type` and `cache-control: no-store`):
  - `GET /healthz`, `GET /api/scenes` (ids, names, primitive counts),
  - `POST /api/jobs` body ≤ 4 KiB `{scene, width, height, samplesPerPass, passes, maxDepth, seed}`
    → 201 `{id}`; 400 on invalid, 413 too big, 429 when `MAX_JOBS` running,
  - `GET /api/jobs/:id` status, `DELETE /api/jobs/:id` cancel,
  - `GET /api/jobs/:id/events` SSE (`retry: 2000`, heartbeat comment every 15 s, max 8 listeners
    per job, closes on `done`/`error`/`cancelled`),
  - `GET /api/jobs/:id/image.png` latest PNG.
  - Serves `web/dist` statically in production (`npm start`); path traversal guarded with
    `path.resolve` + prefix check; only GET/HEAD.
  - `server.requestTimeout`, `headersTimeout`, `keepAliveTimeout` set; unknown routes 404 JSON.

### 3.11 Viewer (`web/`)
- Scene select, width/height presets (320×240, 480×360, 640×480), spp per pass, passes, seed, Render
  / Cancel buttons, progress text "pass n/N · spp · ms", `<canvas>` updated from each PNG
  (`createImageBitmap`), noise-per-pass sparkline (inline SVG, log scale), "Download PNG".
- Pure helpers (`web/src/format.ts`, `web/src/sparkline.ts`) unit-tested with Vitest.
- `data-testid` on: `scene`, `render`, `cancel`, `canvas`, `pass`, `noise`, `status`.

## 4. Testing
- Unit (Vitest, `node` env): math, AABB slab edge cases (axis-parallel rays, ray starting inside),
  each shape, PNG CRC vector (`crc32("IEND") = 0xAE426082`).
- Property (fast-check, `numRuns` 200 default, seeds printed): G1, G2, B1, M1, M2, I1, D1, R1,
  scene validator never throws anything but `SceneError` on arbitrary JSON.
- Integration: server with `RAYLAB_WORKERS=2`, tiny render (32×24, 2 passes) end to end over HTTP
  and SSE; same seed twice ⇒ identical PNG bytes; limits (413, 400, 429); cancel; worker crash
  recovery using a test hook (`RAYLAB_TEST_CRASH_TILE`, only honoured when `NODE_ENV=test`).
- e2e (Playwright, Chromium): pick `cornell`, render 160×120 × 4 passes, wait for pass 4, canvas is
  not uniform (sample pixels via `page.evaluate`), noise sparkline has 3 points; cancel works.
  Screenshot spec gated by `SCREENSHOTS=1` writes `docs/cornell.png` and `docs/spheres.png`.
- Benchmark `npm run bench`: `bvh-stress` scene, 10 000 primary rays, BVH vs brute force (ms and
  speed-up) and full 320×240×16spp render time with 1, 2, 4 workers. README numbers come only from
  running it (state the machine and CPU).

## 5. Security and robustness
- Untrusted input is only the job request body and URL; strict validation with integer ranges,
  total work cap `width·height·spp·passes`, per-job timeout, max concurrent jobs, bounded SSE
  listeners, bounded job retention ⇒ no unbounded CPU or memory.
- Default bind `127.0.0.1`; README warns that `RAYLAB_HOST=0.0.0.0` exposes an unauthenticated
  CPU-heavy service.
- No `eval`, no dynamic `import` of user paths, static files only from `web/dist`.
- Worker messages validated (never trust shape), transfer buffers sized from settings, not message.

## 6. Dependencies (dev only; runtime: none besides workspace packages)
typescript, vitest, fast-check, eslint + typescript-eslint, vite, @playwright/test, @types/node —
pinned to exact versions already proven in this environment by `jobflow`.

## 7. Commit plan
See the nightly handoff; 18 small commits, each compiling with green tests:
scaffold → vec/rng → shapes/aabb → bvh → camera/materials → integrator → render/accumulate →
scenes/validation → bench → png → pool → jobs → http/sse → server tests → web → e2e → docs/CI.
