import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { formatNoise, formatPassLine, parseIntegerInput, parseSize } from "../src/format.js";

describe("formatPassLine", () => {
  it("shows the pass one-based, with spp and rounded milliseconds", () => {
    expect(formatPassLine({ pass: 2, passes: 16, spp: 12, ms: 239.6 })).toBe(
      "pass 3/16 · 12 spp · 240 ms",
    );
  });

  it("shows the first and the last pass", () => {
    expect(formatPassLine({ pass: 0, passes: 1, spp: 4, ms: 0 })).toBe("pass 1/1 · 4 spp · 0 ms");
    expect(formatPassLine({ pass: 3, passes: 4, spp: 16, ms: 1 })).toBe("pass 4/4 · 16 spp · 1 ms");
  });

  it("rejects a pass outside [0, passes)", () => {
    expect(() => formatPassLine({ pass: 4, passes: 4, spp: 1, ms: 1 })).toThrow(RangeError);
    expect(() => formatPassLine({ pass: -1, passes: 4, spp: 1, ms: 1 })).toThrow(RangeError);
    expect(() => formatPassLine({ pass: 0.5, passes: 4, spp: 1, ms: 1 })).toThrow(RangeError);
  });

  it("rejects counts that are not safe integers and times that are not finite", () => {
    expect(() => formatPassLine({ pass: 0, passes: 0, spp: 1, ms: 1 })).toThrow(RangeError);
    expect(() => formatPassLine({ pass: 0, passes: 1, spp: -1, ms: 1 })).toThrow(RangeError);
    expect(() => formatPassLine({ pass: 0, passes: 1, spp: 1, ms: Number.NaN })).toThrow(
      RangeError,
    );
    expect(() => formatPassLine({ pass: 0, passes: 1, spp: 1, ms: -1 })).toThrow(RangeError);
  });
});

describe("formatNoise", () => {
  it("shows a dash when there is no estimate", () => {
    expect(formatNoise(null)).toBe("–");
  });

  it("keeps three significant digits", () => {
    expect(formatNoise(0)).toBe("0.00");
    expect(formatNoise(0.0123456)).toBe("0.0123");
    expect(formatNoise(1)).toBe("1.00");
  });

  it("rejects negative, infinite and NaN values", () => {
    expect(() => formatNoise(-0.1)).toThrow(RangeError);
    expect(() => formatNoise(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => formatNoise(Number.NaN)).toThrow(RangeError);
  });

  it("keeps the value within half a unit of its third significant digit", () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 1e6, noNaN: true, noDefaultInfinity: true }),
        (noise) => {
          const shown = Number(formatNoise(noise));
          expect(Math.abs(shown - noise)).toBeLessThanOrEqual(0.006 * noise);
        },
      ),
    );
  });
});

describe("parseIntegerInput", () => {
  it("accepts whole numbers at both ends of the range, ignoring spaces", () => {
    expect(parseIntegerInput("passes", "1", 1, 256)).toBe(1);
    expect(parseIntegerInput("passes", " 256 ", 1, 256)).toBe(256);
    expect(parseIntegerInput("seed", "0", 0, 4294967295)).toBe(0);
    expect(parseIntegerInput("seed", "4294967295", 0, 4294967295)).toBe(4294967295);
  });

  it("names the field and the range when the value is out of range", () => {
    expect(() => parseIntegerInput("passes", "0", 1, 256)).toThrow(
      "passes must be a whole number from 1 to 256",
    );
    expect(() => parseIntegerInput("passes", "257", 1, 256)).toThrow(RangeError);
  });

  it("rejects text that is not a plain decimal integer", () => {
    for (const raw of ["", " ", "1.5", "1e3", "-1", "0x10", "12a", "+3", "١"]) {
      expect(() => parseIntegerInput("spp", raw, 0, 1000)).toThrow(RangeError);
    }
  });

  it("rejects overlong text without converting it", () => {
    expect(() => parseIntegerInput("seed", "1".repeat(40), 0, Number.MAX_SAFE_INTEGER)).toThrow(
      RangeError,
    );
  });

  it("accepts every integer in a range and rejects every value just outside it", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1_000_000 }),
        fc.integer({ min: 0, max: 1_000_000 }),
        (min, span) => {
          const max = min + span;
          expect(parseIntegerInput("n", String(min), min, max)).toBe(min);
          expect(parseIntegerInput("n", String(max), min, max)).toBe(max);
          if (min > 0) {
            expect(() => parseIntegerInput("n", String(min - 1), min, max)).toThrow(RangeError);
          }
          expect(() => parseIntegerInput("n", String(max + 1), min, max)).toThrow(RangeError);
        },
      ),
    );
  });
});

describe("parseSize", () => {
  it("parses presets written as WIDTHxHEIGHT", () => {
    expect(parseSize("320x240")).toEqual({ width: 320, height: 240 });
    expect(parseSize("640x480")).toEqual({ width: 640, height: 480 });
  });

  it("accepts sides up to 4096 and rejects larger or zero sides", () => {
    expect(parseSize("4096x1")).toEqual({ width: 4096, height: 1 });
    expect(() => parseSize("4097x1")).toThrow(RangeError);
    expect(() => parseSize("0x10")).toThrow(RangeError);
  });

  it("rejects malformed text", () => {
    for (const raw of ["320X240", "320", "320x240x1", "320 x 240", "x240", "", "-1x2", "12345x1"]) {
      expect(() => parseSize(raw)).toThrow(RangeError);
    }
  });
});
