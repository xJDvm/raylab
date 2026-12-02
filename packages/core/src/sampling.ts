import type { Rng } from "./rng.js";
import { Vec3 } from "./vec3.js";

/** Uniform random point on the unit sphere (Marsaglia's height-and-angle method). */
export function randomUnitVector(rng: Rng): Vec3 {
  const z = 2 * rng.next() - 1;
  const phi = 2 * Math.PI * rng.next();
  const r = Math.sqrt(1 - z * z);
  return new Vec3(r * Math.cos(phi), r * Math.sin(phi), z);
}

/**
 * Uniform random point on the triangle `a, b, c` (area measure). Uses the
 * square-to-triangle fold, so the result always lies inside the triangle.
 */
export function sampleTriangle(a: Vec3, b: Vec3, c: Vec3, rng: Rng): Vec3 {
  let u = rng.next();
  let v = rng.next();
  if (u + v > 1) {
    u = 1 - u;
    v = 1 - v;
  }
  return a.add(b.sub(a).scale(u)).add(c.sub(a).scale(v));
}
