import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { SceneError, Vec3, parseScene } from "../src/index.js";

/** Object literal with the fields of `base`, overridden by `fields`. */
type Fields = Record<string, unknown>;

/** A valid scene description with one of each kind of primitive and material. */
function validScene(): Fields {
  return {
    camera: {
      from: [0, 1, 5],
      at: [0, 0, 0],
      up: [0, 1, 0],
      vfovDeg: 40,
      aspect: 1.5,
      aperture: 0.05,
      focusDist: 5,
    },
    background: [0.1, 0.1, 0.1],
    materials: [
      { kind: "lambert", albedo: [0.7, 0.6, 0.5] },
      { kind: "metal", albedo: [0.9, 0.9, 0.9], fuzz: 0.1 },
      { kind: "glass", ior: 1.5 },
      { kind: "emissive", radiance: [4, 4, 4] },
    ],
    spheres: [sphere(), sphere({ center: [0, 3, 0], material: 3 })],
    triangles: [triangle()],
    planes: [plane()],
  };
}

/** A valid scene with the top-level fields of `overrides` replaced. */
function sceneWith(overrides: Fields): Fields {
  return { ...validScene(), ...overrides };
}

/** A sphere of radius 0.5 at the origin with material 0, overridden by `fields`. */
function sphere(fields: Fields = {}): Fields {
  return { center: [0, 0, 0], radius: 0.5, material: 0, ...fields };
}

/** A non-degenerate triangle with material 0, overridden by `fields`. */
function triangle(fields: Fields = {}): Fields {
  return { a: [-1, -1, -1], b: [1, -1, -1], c: [0, -1, 1], material: 0, ...fields };
}

/** The floor plane with material 0, overridden by `fields`. */
function plane(fields: Fields = {}): Fields {
  return { point: [0, -1, 0], normal: [0, 1, 0], material: 0, ...fields };
}

/** Parses `json` and returns the {@link SceneError} it throws; fails if it does not throw one. */
function errorOf(json: unknown): SceneError {
  try {
    parseScene(json);
  } catch (error) {
    if (error instanceof SceneError) {
      return error;
    }
    throw error;
  }
  throw new Error("expected parseScene to reject the description");
}

/** True when `json` is accepted by {@link parseScene}; other rejections are rethrown. */
function accepts(json: unknown): boolean {
  try {
    parseScene(json);
    return true;
  } catch (error) {
    if (error instanceof SceneError) {
      return false;
    }
    throw error;
  }
}

/**
 * Parses `json` and returns `true` when it either succeeds or throws a
 * {@link SceneError}. Any other exception fails the assertion.
 */
function parsesOrSceneError(json: unknown): boolean {
  try {
    parseScene(json);
    return true;
  } catch (error) {
    return error instanceof SceneError;
  }
}

describe("parseScene: accepted input", () => {
  it("builds a valid scene with its primitives, materials and lights", () => {
    const scene = parseScene(validScene());
    expect(scene.bvh.prims.length).toBe(3);
    expect(scene.planes.length).toBe(1);
    expect(scene.materials.length).toBe(4);
    expect(scene.lights.length).toBe(1);
  });

  it("accepts a minimal scene with only a camera and an empty material table", () => {
    const scene = parseScene({
      camera: { from: [0, 0, 5], at: [0, 0, 0], up: [0, 1, 0], vfovDeg: 40, aspect: 1 },
      materials: [],
    });
    expect(scene.bvh.prims.length).toBe(0);
    expect(scene.background).toEqual(new Vec3(0, 0, 0));
  });

  it("accepts the limits: 10 000 primitives and 256 emissive spheres", () => {
    const manySpheres = Array.from({ length: 10_000 }, (_, i) => sphere({ center: [i, 0, 0] }));
    expect(
      accepts(sceneWith({ spheres: manySpheres.slice(0, 9_999), triangles: [], planes: [plane()] })),
    ).toBe(true);

    const lights = Array.from({ length: 256 }, (_, i) => sphere({ center: [i, 0, 0], material: 3 }));
    expect(accepts(sceneWith({ spheres: lights, triangles: [], planes: [] }))).toBe(true);
  });
});

describe("parseScene: errors carry the JSON path", () => {
  it("names the albedo component that is above 1", () => {
    const error = errorOf(
      sceneWith({ materials: [{ kind: "lambert", albedo: [0.7, 1.5, 0.5] }] }),
    );
    expect(error).toBeInstanceOf(SceneError);
    expect(error.path).toBe("$.materials[0].albedo[1]");
    expect(error.message).toMatch(/^\$\.materials\[0\]\.albedo\[1\]: /);
  });

  it("rejects a negative albedo component of a metal", () => {
    const error = errorOf(
      sceneWith({ materials: [{ kind: "metal", albedo: [-0.1, 0, 0], fuzz: 0 }] }),
    );
    expect(error.path).toBe("$.materials[0].albedo[0]");
  });

  it("rejects a fuzz outside [0, 1]", () => {
    const error = errorOf(
      sceneWith({ materials: [{ kind: "metal", albedo: [1, 1, 1], fuzz: 1.2 }] }),
    );
    expect(error.path).toBe("$.materials[0].fuzz");
  });

  it.each([0.5, 3.5, Number.NaN])("rejects glass with ior %s", (ior) => {
    const error = errorOf(sceneWith({ materials: [{ kind: "glass", ior }] }));
    expect(error.path).toBe("$.materials[0].ior");
  });

  it("rejects emitted radiance above 1000", () => {
    const error = errorOf(
      sceneWith({ materials: [{ kind: "emissive", radiance: [1500, 1, 1] }] }),
    );
    expect(error.path).toBe("$.materials[0].radiance[0]");
  });

  it("rejects a non-finite radius with the path of the sphere", () => {
    const error = errorOf(sceneWith({ spheres: [sphere({ radius: Number.NaN })] }));
    expect(error.path).toBe("$.spheres[0].radius");
    expect(error.message).toContain("finite");
  });

  it("rejects an infinite coordinate", () => {
    const error = errorOf(sceneWith({ spheres: [sphere({ center: [0, Number.POSITIVE_INFINITY, 0] })] }));
    expect(error.path).toBe("$.spheres[0].center[1]");
  });

  it("rejects a zero radius", () => {
    const error = errorOf(sceneWith({ spheres: [sphere({ radius: 0 })] }));
    expect(error.path).toBe("$.spheres[0].radius");
  });

  it("rejects more than 10 000 primitives at the first one over the limit", () => {
    const tooMany = Array.from({ length: 10_001 }, () => sphere());
    const error = errorOf(sceneWith({ spheres: tooMany, triangles: [], planes: [] }));
    expect(error.path).toBe("$.spheres[10000]");
    expect(error.message).toContain("10000 primitives");
  });

  it("counts planes towards the primitive limit", () => {
    const error = errorOf(
      sceneWith({
        spheres: Array.from({ length: 10_000 }, () => sphere()),
        triangles: [],
        planes: [plane()],
      }),
    );
    expect(error.path).toBe("$.planes[0]");
  });

  it("rejects more than 64 materials", () => {
    const materials = Array.from({ length: 65 }, () => ({ kind: "glass", ior: 1.5 }));
    const error = errorOf(sceneWith({ materials }));
    expect(error.path).toBe("$.materials");
  });

  it("rejects the 257th emissive sphere", () => {
    const lights = Array.from({ length: 257 }, () => sphere({ material: 3 }));
    const error = errorOf(sceneWith({ spheres: lights, triangles: [], planes: [] }));
    expect(error.path).toBe("$.spheres[256]");
    expect(error.message).toContain("emissive");
  });

  it("rejects a collinear triangle", () => {
    const error = errorOf(sceneWith({ triangles: [triangle({ c: [2, -1, -1] })] }));
    expect(error.path).toBe("$.triangles[0]");
  });

  it("rejects an emissive plane", () => {
    const error = errorOf(sceneWith({ planes: [plane({ material: 3 })] }));
    expect(error.path).toBe("$.planes[0].material");
  });

  it("rejects a zero plane normal", () => {
    const error = errorOf(sceneWith({ planes: [plane({ normal: [0, 0, 0] })] }));
    expect(error.path).toBe("$.planes[0].normal");
  });

  it.each([4, -1, 0.5, "0"])("rejects material index %j", (material) => {
    const error = errorOf(sceneWith({ spheres: [sphere({ material })] }));
    expect(error.path).toBe("$.spheres[0].material");
  });

  it("rejects an unknown key, naming its path", () => {
    expect(errorOf(sceneWith({ sky: "blue" })).path).toBe("$.sky");
    expect(errorOf(sceneWith({ spheres: [sphere({ colour: [1, 1, 1] })] })).path).toBe(
      "$.spheres[0].colour",
    );
  });

  it("rejects a missing camera at the root", () => {
    const scene = validScene();
    delete scene.camera;
    const error = errorOf(scene);
    expect(error.path).toBe("$");
    expect(error.message).toContain("camera");
  });

  it.each([null, [], "scene", 3])("rejects the root value %j", (json) => {
    expect(errorOf(json).path).toBe("$");
  });

  it("rejects a camera whose up vector is parallel to the view axis", () => {
    const camera = { from: [0, 0, 5], at: [0, 0, 0], up: [0, 0, 1], vfovDeg: 40, aspect: 1 };
    expect(errorOf(sceneWith({ camera })).path).toBe("$.camera");
  });

  it("rejects a camera whose eye and target coincide", () => {
    const camera = { from: [1, 1, 1], at: [1, 1, 1], up: [0, 1, 0], vfovDeg: 40, aspect: 1 };
    expect(errorOf(sceneWith({ camera })).path).toBe("$.camera");
  });

  it.each([0, 180])("rejects a field of view of %s degrees", (vfovDeg) => {
    const camera = { from: [0, 0, 5], at: [0, 0, 0], up: [0, 1, 0], vfovDeg, aspect: 1 };
    expect(errorOf(sceneWith({ camera })).path).toBe("$.camera.vfovDeg");
  });

  it("rejects a vector with the wrong number of components", () => {
    const camera = { from: [0, 0], at: [0, 0, 0], up: [0, 1, 0], vfovDeg: 40, aspect: 1 };
    expect(errorOf(sceneWith({ camera })).path).toBe("$.camera.from");
  });

  it("rejects a numeric string where a number is expected", () => {
    const error = errorOf(sceneWith({ spheres: [sphere({ radius: "0.5" })] }));
    expect(error.path).toBe("$.spheres[0].radius");
  });

  it("rejects an unknown material kind", () => {
    const error = errorOf(sceneWith({ materials: [{ kind: "plastic" }] }));
    expect(error.path).toBe("$.materials[0].kind");
  });

  it("rejects a material without a kind", () => {
    expect(errorOf(sceneWith({ materials: [{ ior: 1.5 }] })).path).toBe("$.materials[0]");
  });

  it("rejects a negative background component", () => {
    expect(errorOf(sceneWith({ background: [0, -1, 0] })).path).toBe("$.background[1]");
  });

  it("rejects a materials entry that is not an array", () => {
    expect(errorOf(sceneWith({ materials: { 0: { kind: "glass", ior: 1.5 } } })).path).toBe(
      "$.materials",
    );
  });
});

describe("parseScene: fuzzing", () => {
  it("throws only SceneError for arbitrary JSON", () => {
    fc.assert(
      fc.property(fc.jsonValue(), (json) => {
        expect(parsesOrSceneError(json)).toBe(true);
      }),
      { numRuns: 200 },
    );
  });

  it("throws only SceneError for arbitrary values in every scene key", () => {
    const anyValue = fc.jsonValue();
    fc.assert(
      fc.property(
        fc.record({
          camera: anyValue,
          background: anyValue,
          materials: anyValue,
          spheres: fc.array(anyValue, { maxLength: 4 }),
          triangles: fc.array(anyValue, { maxLength: 4 }),
          planes: fc.array(anyValue, { maxLength: 4 }),
        }),
        (json) => {
          expect(parsesOrSceneError(json)).toBe(true);
        },
      ),
      { numRuns: 200 },
    );
  });

  it("accepts an albedo component exactly when it is a finite number in [0, 1]", () => {
    fc.assert(
      fc.property(fc.double(), (x) => {
        const json = sceneWith({
          materials: [{ kind: "lambert", albedo: [x, 0, 0] }],
          spheres: [],
          triangles: [],
          planes: [],
        });
        expect(accepts(json)).toBe(Number.isFinite(x) && x >= 0 && x <= 1);
      }),
      { numRuns: 200 },
    );
  });

  it("accepts an index of refraction exactly when it lies in [1, 3]", () => {
    fc.assert(
      fc.property(fc.double(), (ior) => {
        const json = sceneWith({
          materials: [{ kind: "glass", ior }],
          spheres: [],
          triangles: [],
          planes: [],
        });
        expect(accepts(json)).toBe(Number.isFinite(ior) && ior >= 1 && ior <= 3);
      }),
      { numRuns: 200 },
    );
  });
});
