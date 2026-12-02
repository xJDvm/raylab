import { inflateSync } from "node:zlib";

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { crc32, encodePng } from "../src/index.js";

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

interface Chunk {
  readonly type: string;
  readonly data: Buffer;
}

/** Splits a PNG file into chunks, verifying each CRC along the way. */
function readChunks(png: Uint8Array): Chunk[] {
  const buf = Buffer.from(png);
  expect([...buf.subarray(0, 8)]).toEqual(SIGNATURE);
  const chunks: Chunk[] = [];
  let offset = 8;
  while (offset < buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString("latin1");
    const data = buf.subarray(offset + 8, offset + 8 + length);
    const stored = buf.readUInt32BE(offset + 8 + length);
    expect(stored).toBe(crc32(buf.subarray(offset + 4, offset + 8 + length)));
    chunks.push({ type, data });
    offset += 12 + length;
  }
  expect(offset).toBe(buf.length);
  return chunks;
}

/** Inflates IDAT and removes the filter byte of each scanline, asserting it is 0. */
function unfilter(idat: Buffer, width: number, height: number): Buffer {
  const stride = width * 4;
  const raw = inflateSync(idat);
  expect(raw.length).toBe(height * (stride + 1));
  const pixels = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    expect(raw[y * (stride + 1)]).toBe(0);
    raw.copy(pixels, y * stride, y * (stride + 1) + 1, (y + 1) * (stride + 1));
  }
  return pixels;
}

describe("crc32", () => {
  it("matches the IEND checksum from the PNG specification", () => {
    expect(crc32(new TextEncoder().encode("IEND"))).toBe(0xae426082);
  });

  it("matches the standard check value for '123456789'", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });

  it("is zero for empty input", () => {
    expect(crc32(new Uint8Array(0))).toBe(0);
  });

  it("always returns an unsigned 32-bit value", () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 64 }), (data) => {
        const value = crc32(data);
        expect(Number.isInteger(value)).toBe(true);
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThanOrEqual(0xffffffff);
      }),
    );
  });
});

describe("encodePng", () => {
  const pixels2x2 = Uint8Array.of(
    255, 0, 0, 255, 0, 255, 0, 128,
    0, 0, 255, 0, 10, 20, 30, 40,
  );

  it("starts with the PNG signature", () => {
    const png = encodePng(2, 2, pixels2x2);
    expect([...png.subarray(0, 8)]).toEqual(SIGNATURE);
  });

  it("writes an IHDR with 2×2, 8-bit RGBA, no interlace", () => {
    const [ihdr] = readChunks(encodePng(2, 2, pixels2x2));
    expect(ihdr?.type).toBe("IHDR");
    expect(ihdr?.data.length).toBe(13);
    expect(ihdr?.data.readUInt32BE(0)).toBe(2);
    expect(ihdr?.data.readUInt32BE(4)).toBe(2);
    expect([...(ihdr?.data.subarray(8) ?? [])]).toEqual([8, 6, 0, 0, 0]);
  });

  it("orders chunks IHDR, IDAT, IEND", () => {
    const types = readChunks(encodePng(2, 2, pixels2x2)).map((c) => c.type);
    expect(types).toEqual(["IHDR", "IDAT", "IEND"]);
  });

  it("inflates IDAT to rows that start with filter byte 0", () => {
    const chunks = readChunks(encodePng(2, 2, pixels2x2));
    const idat = chunks.find((c) => c.type === "IDAT");
    expect(idat).toBeDefined();
    expect(inflateSync(idat?.data ?? Buffer.alloc(0)).length).toBe(2 * (1 + 2 * 4));
    expect([...unfilter(idat?.data ?? Buffer.alloc(0), 2, 2)]).toEqual([...pixels2x2]);
  });

  it("ends with an empty IEND chunk", () => {
    const png = Buffer.from(encodePng(2, 2, pixels2x2));
    expect([...png.subarray(-12)]).toEqual([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
  });

  it("round-trips arbitrary small images", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 12 }),
        fc.integer({ min: 1, max: 12 }),
        fc.infiniteStream(fc.integer({ min: 0, max: 255 })),
        (width, height, stream) => {
          const rgba = Uint8Array.from(
            { length: width * height * 4 },
            () => stream.next().value,
          );
          const chunks = readChunks(encodePng(width, height, rgba));
          const ihdr = chunks[0]?.data ?? Buffer.alloc(0);
          expect(ihdr.readUInt32BE(0)).toBe(width);
          expect(ihdr.readUInt32BE(4)).toBe(height);
          const idat = chunks.find((c) => c.type === "IDAT")?.data ?? Buffer.alloc(0);
          expect([...unfilter(idat, width, height)]).toEqual([...rgba]);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("accepts the largest dimension in one direction", () => {
    const rgba = new Uint8Array(4 * 4096);
    expect(() => encodePng(4096, 1, rgba)).not.toThrow();
  });

  it.each([
    ["zero width", 0, 1],
    ["zero height", 1, 0],
    ["negative width", -1, 1],
    ["fractional height", 1, 1.5],
    ["NaN width", Number.NaN, 1],
    ["infinite height", 1, Number.POSITIVE_INFINITY],
    ["width above 4096", 4097, 1],
    ["height above 4096", 1, 4097],
  ])("rejects %s", (_label, width, height) => {
    expect(() => encodePng(width, height, new Uint8Array(4 * 16))).toThrow(RangeError);
  });

  it.each([
    ["too short", 3],
    ["too long", 17],
    ["empty", 0],
  ])("rejects rgba that is %s", (_label, length) => {
    expect(() => encodePng(2, 2, new Uint8Array(length))).toThrow(RangeError);
  });
});
