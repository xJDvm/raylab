/**
 * Self-intersection offset used across the renderer. Secondary rays are
 * started `EPS` away from the surface they leave. This is the single
 * definition; every other module imports it from here.
 */
export const EPS = 1e-4;

/**
 * Immutable three-component vector used for points, directions and colours.
 *
 * Operations return new instances and never mutate their operands.
 */
export class Vec3 {
  /** X component. */
  readonly x: number;
  /** Y component. */
  readonly y: number;
  /** Z component. */
  readonly z: number;

  /** Creates a vector from its components. */
  constructor(x: number, y: number, z: number) {
    this.x = x;
    this.y = y;
    this.z = z;
  }

  /** Component-wise sum `this + o`. */
  add(o: Vec3): Vec3 {
    return new Vec3(this.x + o.x, this.y + o.y, this.z + o.z);
  }

  /** Component-wise difference `this - o`. */
  sub(o: Vec3): Vec3 {
    return new Vec3(this.x - o.x, this.y - o.y, this.z - o.z);
  }

  /** Component-wise (Hadamard) product, used for colour attenuation. */
  mul(o: Vec3): Vec3 {
    return new Vec3(this.x * o.x, this.y * o.y, this.z * o.z);
  }

  /** Scalar product `s · this`. */
  scale(s: number): Vec3 {
    return new Vec3(this.x * s, this.y * s, this.z * s);
  }

  /** Negation `-this`. */
  neg(): Vec3 {
    return new Vec3(-this.x, -this.y, -this.z);
  }

  /** Dot product `this · o`. */
  dot(o: Vec3): number {
    return this.x * o.x + this.y * o.y + this.z * o.z;
  }

  /** Cross product `this × o`, right-handed. */
  cross(o: Vec3): Vec3 {
    return new Vec3(
      this.y * o.z - this.z * o.y,
      this.z * o.x - this.x * o.z,
      this.x * o.y - this.y * o.x,
    );
  }

  /** Squared Euclidean length. */
  lengthSquared(): number {
    return this.dot(this);
  }

  /** Euclidean length. */
  length(): number {
    return Math.sqrt(this.lengthSquared());
  }

  /**
   * Unit vector in the same direction.
   *
   * @throws {RangeError} if the vector has zero length or a non-finite length.
   */
  normalize(): Vec3 {
    const len = this.length();
    if (!(len > 0) || !Number.isFinite(len)) {
      throw new RangeError("cannot normalize a zero or non-finite vector");
    }
    return this.scale(1 / len);
  }

  /**
   * Mirror reflection of this incident direction about the unit normal `n`:
   * `this - 2 (this · n) n`.
   */
  reflect(n: Vec3): Vec3 {
    return this.sub(n.scale(2 * this.dot(n)));
  }

  /**
   * Refraction of this unit incident direction through a surface with unit
   * normal `n`, using Snell's law (Heckbert's vector form).
   *
   * `n` must face against the incident direction (`this · n <= 0`).
   * `etaRatio` is `n_incident / n_transmitted`. For `etaRatio === 1` the
   * direction is returned unchanged.
   *
   * @returns the unit transmitted direction, or `null` on total internal
   *   reflection, when no transmitted direction exists.
   */
  refract(n: Vec3, etaRatio: number): Vec3 | null {
    const cosI = Math.min(-this.dot(n), 1);
    // Written as 1 - η² + (η·cosI)² rather than 1 - η²(1 - cosI²): the latter
    // rounds cosI² away for near-normal incidence, so sqrt(k) collapses to 0
    // while cosI does not, displacing the result by cosI along n. With this
    // form η = 1 gives k = cosI² exactly, and the two terms cancel.
    const etaCos = etaRatio * cosI;
    const k = 1 - etaRatio * etaRatio + etaCos * etaCos;
    if (k < 0) {
      return null;
    }
    return this.scale(etaRatio).add(n.scale(etaCos - Math.sqrt(k)));
  }

  /** True when every component differs from `o` by at most `tol`. */
  nearlyEquals(o: Vec3, tol = 1e-9): boolean {
    return (
      Math.abs(this.x - o.x) <= tol &&
      Math.abs(this.y - o.y) <= tol &&
      Math.abs(this.z - o.z) <= tol
    );
  }
}
