import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { NOISE_FLOOR, polylineAttribute, sparklinePoints } from "../src/sparkline.js";

describe("sparklinePoints", () => {
  it("returns no points for an empty series", () => {
    expect(sparklinePoints([], 240, 48)).toEqual([]);
  });

  it("puts a single value at the centre of the chart", () => {
    expect(sparklinePoints([0.25], 240, 48)).toEqual([{ x: 120, y: 24 }]);
  });

  it("spans the full width and the vertical margins for two values", () => {
    const points = sparklinePoints([1e-3, 1e-1], 100, 50);
    expect(points).toEqual([
      { x: 0, y: 48 },
      { x: 100, y: 2 },
    ]);
  });

  it("uses a logarithmic scale: equal ratios give equal vertical steps", () => {
    const points = sparklinePoints([1e-1, 1e-2, 1e-3, 1e-4], 90, 50);
    const steps = points.slice(1).map((point, index) => (points[index]?.y ?? 0) - point.y);
    for (const step of steps) {
      expect(step).toBeCloseTo(steps[0] ?? Number.NaN, 9);
    }
    expect(points.map((point) => point.x)).toEqual([0, 30, 60, 90]);
  });

  it("draws zero at the noise floor, so the logarithm stays finite", () => {
    expect(sparklinePoints([0, 1], 100, 50)).toEqual(sparklinePoints([NOISE_FLOOR, 1], 100, 50));
    const [zero] = sparklinePoints([0, 1], 100, 50);
    expect(zero?.y).toBe(48);
  });

  it("keeps a flat series on the centre line", () => {
    const points = sparklinePoints([0.5, 0.5, 0.5], 100, 50);
    expect(points.map((point) => point.y)).toEqual([25, 25, 25]);
  });

  it("draws larger noise higher, and the points stay inside the chart", () => {
    fc.assert(
      fc.property(
        fc.array(fc.double({ min: 0, max: 1000, noNaN: true, noDefaultInfinity: true }), {
          minLength: 2,
          maxLength: 32,
        }),
        (values) => {
          const points = sparklinePoints(values, 240, 48);
          expect(points).toHaveLength(values.length);
          for (const point of points) {
            expect(point.x).toBeGreaterThanOrEqual(0);
            expect(point.x).toBeLessThanOrEqual(240);
            expect(point.y).toBeGreaterThanOrEqual(2);
            expect(point.y).toBeLessThanOrEqual(46);
          }
          values.forEach((a, i) => {
            values.forEach((b, j) => {
              if (Math.max(a, NOISE_FLOOR) < Math.max(b, NOISE_FLOOR)) {
                expect(points[i]?.y ?? 0).toBeGreaterThanOrEqual((points[j]?.y ?? 0) - 1e-9);
              }
            });
          });
        },
      ),
    );
  });

  it("rejects values that are not finite or are negative", () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -1e-9]) {
      expect(() => sparklinePoints([0.1, bad], 240, 48)).toThrow(RangeError);
    }
  });

  it("rejects a chart size that cannot hold the margins", () => {
    expect(() => sparklinePoints([1], 0, 48)).toThrow(RangeError);
    expect(() => sparklinePoints([1], Number.NaN, 48)).toThrow(RangeError);
    expect(() => sparklinePoints([1], 240, 4)).toThrow(RangeError);
    expect(() => sparklinePoints([1], 240, Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});

describe("polylineAttribute", () => {
  it("formats points as x,y pairs separated by spaces, with two decimals", () => {
    expect(
      polylineAttribute([
        { x: 0, y: 48 },
        { x: 100, y: 2.5 },
      ]),
    ).toBe("0.00,48.00 100.00,2.50");
  });

  it("returns an empty string for no points", () => {
    expect(polylineAttribute([])).toBe("");
  });
});
