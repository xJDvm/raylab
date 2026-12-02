import { assertFiniteVec } from "./finite.js";
import { Ray } from "./ray.js";
import type { Rng } from "./rng.js";
import { Vec3 } from "./vec3.js";

/** Parameters of a look-at camera with optional thin-lens depth of field. */
export interface CameraOptions {
  /** Eye position, where pinhole rays originate. */
  readonly from: Vec3;
  /** Point the view axis points at. The central ray is parallel to `at - from`. */
  readonly at: Vec3;
  /** Approximate up direction. Must not be parallel to the view axis. */
  readonly up: Vec3;
  /** Full vertical field of view in degrees, strictly between 0 and 180. */
  readonly vfovDeg: number;
  /** Width over height of the image plane, strictly positive. */
  readonly aspect: number;
  /** Lens diameter. `0` gives a pinhole camera with no depth of field. */
  readonly aperture: number;
  /**
   * Distance from the eye to the plane of perfect focus, strictly positive.
   * Defaults to `|from - at|`, which makes `at` sharp when `aperture > 0`.
   */
  readonly focusDist?: number;
}

/**
 * Look-at perspective camera. Image coordinates `(s, t)` lie in `[0, 1]²`:
 * `s` grows to the right, `t` grows upward, and `(0.5, 0.5)` is the centre.
 *
 * With `aperture > 0` the origin is sampled uniformly on a disk (thin lens),
 * so points on the plane at `focusDist` stay sharp and everything else blurs.
 */
export class Camera {
  private readonly from: Vec3;
  private readonly right: Vec3;
  private readonly camUp: Vec3;
  private readonly lensRadius: number;
  private readonly lowerLeft: Vec3;
  private readonly horizontal: Vec3;
  private readonly vertical: Vec3;

  /**
   * @throws {RangeError} if a vector is not finite, `from` and `at` coincide,
   *   `up` is parallel to the view axis, or a numeric parameter is out of range.
   */
  constructor(options: CameraOptions) {
    const { from, at, up, vfovDeg, aspect, aperture } = options;
    assertFiniteVec(from, "camera from");
    assertFiniteVec(at, "camera at");
    assertFiniteVec(up, "camera up");
    if (!(vfovDeg > 0 && vfovDeg < 180)) {
      throw new RangeError("camera vfovDeg must lie strictly between 0 and 180");
    }
    if (!(aspect > 0) || !Number.isFinite(aspect)) {
      throw new RangeError("camera aspect must be a positive finite number");
    }
    if (!(aperture >= 0) || !Number.isFinite(aperture)) {
      throw new RangeError("camera aperture must be a non-negative finite number");
    }

    const offset = from.sub(at);
    const dist = offset.length();
    if (!(dist > 0) || !Number.isFinite(dist)) {
      throw new RangeError("camera from and at must be distinct");
    }
    const focusDist = options.focusDist ?? dist;
    if (!(focusDist > 0) || !Number.isFinite(focusDist)) {
      throw new RangeError("camera focusDist must be a positive finite number");
    }

    // Orthonormal camera basis: `back` points from the view target to the eye.
    const back = offset.scale(1 / dist);
    const rightRaw = up.cross(back);
    const rightLen = rightRaw.length();
    if (!(rightLen > 0) || !Number.isFinite(rightLen)) {
      throw new RangeError("camera up must not be parallel to the view axis");
    }
    this.right = rightRaw.scale(1 / rightLen);
    this.camUp = back.cross(this.right);

    // The image plane sits at `focusDist` along the view axis.
    const halfHeight = Math.tan((vfovDeg * Math.PI) / 360) * focusDist;
    this.horizontal = this.right.scale(2 * aspect * halfHeight);
    this.vertical = this.camUp.scale(2 * halfHeight);
    this.lowerLeft = from
      .sub(this.horizontal.scale(0.5))
      .sub(this.vertical.scale(0.5))
      .sub(back.scale(focusDist));

    this.from = from;
    this.lensRadius = aperture / 2;
  }

  /**
   * Unit primary ray through image point `(s, t)`. With a non-zero aperture
   * the origin is drawn from the lens using `rng`; with aperture `0` the rng
   * is not consumed and the origin is exactly `from`.
   */
  ray(s: number, t: number, rng: Rng): Ray {
    const point = this.lowerLeft.add(this.horizontal.scale(s)).add(this.vertical.scale(t));
    if (this.lensRadius === 0) {
      return new Ray(this.from, point.sub(this.from).normalize());
    }
    // Uniform point on the disk: radius sqrt(u) keeps the area density flat.
    const r = this.lensRadius * Math.sqrt(rng.next());
    const phi = 2 * Math.PI * rng.next();
    const origin = this.from
      .add(this.right.scale(r * Math.cos(phi)))
      .add(this.camUp.scale(r * Math.sin(phi)));
    return new Ray(origin, point.sub(origin).normalize());
  }
}
