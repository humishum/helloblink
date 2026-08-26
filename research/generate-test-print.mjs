/**
 * Builds a known-pattern 384x512 PNG for upload diagnostics.
 *
 * Pure black/white so dithering on or off packs the same bits. Large blocks so
 * the app's 18px padded scale still leaves an obvious print.
 *
 * Usage: node research/generate-test-print.mjs
 */
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { deflateSync } from "node:zlib";

export const WIDTH = 384;
export const HEIGHT = 512;
export const ROW_BYTES = 48;

/** True = black pixel. Keep this in sync with tests/protocol.test.ts. */
export function isTestPrintBlack(x, y) {
  if (x < 8 || x >= WIDTH - 8 || y < 8 || y >= HEIGHT - 8) return true;
  if (y >= 16 && y < 48) return true;
  if (y >= 64 && y < 160) return x < WIDTH / 2;
  if (y >= 176 && y < 256) return Math.floor(x / 16) % 2 === 0;
  if (y >= 272 && y < 400) {
    return (Math.floor(x / 32) + Math.floor(y / 32)) % 2 === 0;
  }
  if (y >= 420 && y < 492) {
    const block = Math.min(7, Math.floor(x / 48));
    return (x + y) % 8 <= block;
  }
  return false;
}

export function packTestPrint() {
  const pixels = new Uint8Array(ROW_BYTES * HEIGHT);
  let blackBits = 0;
  for (let y = 0; y < HEIGHT; y += 1) {
    for (let x = 0; x < WIDTH; x += 1) {
      if (!isTestPrintBlack(x, y)) continue;
      pixels[y * ROW_BYTES + (x >> 3)] |= 0x80 >> (x & 7);
      blackBits += 1;
    }
  }
  return { pixels, blackBits };
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBytes = Buffer.from(type, "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crcInput = Buffer.concat([typeBytes, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(crcInput));
  return Buffer.concat([length, crcInput, crc]);
}

function encodePng() {
  const scanlines = Buffer.alloc(HEIGHT * (1 + WIDTH * 3));
  for (let y = 0; y < HEIGHT; y += 1) {
    const row = y * (1 + WIDTH * 3);
    scanlines[row] = 0;
    for (let x = 0; x < WIDTH; x += 1) {
      const value = isTestPrintBlack(x, y) ? 0 : 255;
      const pixel = row + 1 + x * 3;
      scanlines[pixel] = value;
      scanlines[pixel + 1] = value;
      scanlines[pixel + 2] = value;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(WIDTH, 0);
  ihdr.writeUInt32BE(HEIGHT, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(scanlines, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function hex(bytes, start, length) {
  return Buffer.from(bytes.subarray(start, start + length)).toString("hex");
}

const here = dirname(fileURLToPath(import.meta.url));
const pngPath = join(here, "test-print.png");
const jsonPath = join(here, "test-print-expected.json");

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const png = encodePng();
  const packed = packTestPrint();
  const expected = {
    width: WIDTH,
    height: HEIGHT,
    rowBytes: ROW_BYTES,
    blackBits: packed.blackBits,
    sha256: createHash("sha256").update(packed.pixels).digest("hex"),
    firstRowHex: hex(packed.pixels, 0, ROW_BYTES),
    solidBarRowHex: hex(packed.pixels, 16 * ROW_BYTES, ROW_BYTES),
    lastRowHex: hex(packed.pixels, (HEIGHT - 1) * ROW_BYTES, ROW_BYTES),
    // init + density 15 + first 128-row GS v 0 segment header. The raster is
    // split into <=128-row segments (never a multiple of 48 rows), so the
    // first header declares 0x80 rows rather than the full image height.
    copies1PrefixHex: "1b401d49f00f1d76300030008000",
  };

  writeFileSync(pngPath, png);
  writeFileSync(jsonPath, `${JSON.stringify(expected, null, 2)}\n`);
  console.log(`wrote ${pngPath} (${png.length} bytes)`);
  console.log(expected);
}
