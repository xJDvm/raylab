import { deflateSync } from "node:zlib";

/** Largest accepted PNG width or height, in pixels. */
export const MAX_PNG_DIMENSION = 4096;

const SIGNATURE = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);

/** Bytes per pixel in the RGBA8 input. */
const CHANNELS = 4;

/** Colour type 6: truecolour with alpha. */
const COLOR_TYPE_RGBA = 6;

/** CRC-32 (IEEE 802.3, reflected polynomial 0xEDB88320) lookup table. */
const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

/**
 * Computes the CRC-32 checksum used by PNG chunks.
 *
 * @param data bytes to checksum.
 * @returns the unsigned 32-bit CRC, e.g. `crc32("IEND") === 0xae426082`.
 */
export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Encodes an RGBA8 image as a PNG file (colour type 6, bit depth 8, no
 * interlacing). Every scanline uses filter type 0 and the pixel data is
 * compressed with zlib from `node:zlib`.
 *
 * @param width image width in pixels, an integer in `[1, 4096]`.
 * @param height image height in pixels, an integer in `[1, 4096]`.
 * @param rgba `width · height · 4` bytes, row-major, top row first.
 * @returns the complete PNG file.
 * @throws {RangeError} if a dimension is not an integer in `[1, 4096]` or
 *   `rgba` does not hold exactly `width · height · 4` bytes.
 */
export function encodePng(width: number, height: number, rgba: Uint8Array): Uint8Array {
  assertDimension(width, "width");
  assertDimension(height, "height");
  const expected = width * height * CHANNELS;
  if (rgba.length !== expected) {
    throw new RangeError(`rgba must hold ${expected} bytes, got ${rgba.length}`);
  }

  const stride = width * CHANNELS;
  const raw = new Uint8Array(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    // The filter-type byte stays 0 (None) for every scanline.
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }

  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header[8] = 8; // bit depth
  header[9] = COLOR_TYPE_RGBA;
  header[10] = 0; // compression method: deflate
  header[11] = 0; // filter method: adaptive
  header[12] = 0; // interlace method: none

  const chunks = [
    SIGNATURE,
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", new Uint8Array(0)),
  ];
  const total = chunks.reduce((sum, part) => sum + part.length, 0);
  const png = new Uint8Array(total);
  let offset = 0;
  for (const part of chunks) {
    png.set(part, offset);
    offset += part.length;
  }
  return png;
}

/** Builds one PNG chunk: length, type, data and the CRC over type and data. */
function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) {
    out[4 + i] = type.charCodeAt(i);
  }
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function assertDimension(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 1 || value > MAX_PNG_DIMENSION) {
    throw new RangeError(`${name} must be an integer in [1, ${MAX_PNG_DIMENSION}], got ${value}`);
  }
}
