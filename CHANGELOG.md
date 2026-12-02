# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0] - 2026-12-01

### Added

- Core package (`@raylab/core`, no runtime dependencies):
  - Vector math and a deterministic, counter-based random number generator (32-bit mixer).
  - Ray, AABB and intersection routines for spheres, planes, triangles and boxes.
  - Binned surface area heuristic BVH (12 bins, leaves of at most 4 primitives).
  - Camera, Lambertian, metal (with fuzz) and glass (Schlick Fresnel) materials.
  - Path tracing integrator with emissive area lights and next-event estimation.
  - Tile renderer and pass accumulator, with the determinism invariants R1 (per-pixel random streams) and D1 (tile independence).
  - Built-in scenes (`cornell`, `spheres`, `bvh-stress`) and JSON scene validation.
- Server package (`@raylab/server`):
  - Environment configuration with validation of every variable.
  - `worker_threads` pool for tile rendering.
  - Job manager with limits on resolution, samples, concurrent jobs and wall-clock time, and with cancellation.
  - HTTP API on `node:http` with a Server-Sent Events progress stream, PNG output and static file serving.
  - PNG encoder built on `node:zlib`.
- Web viewer (`@raylab/web`): scene and settings form, progressive canvas, pass counter and per-pass noise chart.
- Tests: Vitest unit and property tests (fast-check), server integration tests, and a Playwright end-to-end suite that drives the viewer in Chromium.
- Benchmark (`npm run bench`) comparing BVH traversal against brute force on the `bvh-stress` scene.
- Continuous integration workflow (build, typecheck, lint, tests, audit on Node 22 and 24; end-to-end tests on Node 22).
- README, design document, and MIT license.
