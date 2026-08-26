import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { rgbaToMonochromeRaster, type PrinterJob } from "../lib/printer/client";
import {
  packTestPrint,
  WIDTH,
  HEIGHT,
  isTestPrintBlack,
} from "../research/generate-test-print.mjs";
import {
  CMD_TAG_NEXT,
  buildHelloBlinkPrefix,
  buildHelloBlinkPrintCommands,
  buildHelloBlinkPrintStream,
  densityByte,
  summarizeHelloBlinkPayload,
} from "../lib/printer/web-bluetooth";

function job(overrides?: Partial<PrinterJob>): PrinterJob {
  return {
    target: {
      address: "26:00:01:03:6A:43",
      name: "HB-6A43",
      namePrefix: "HB-",
    },
    raster: {
      width: 384,
      height: 2,
      rowBytes: 48,
      pixels: new Uint8Array(96).fill(0xa5),
    },
    options: { density: 3, copies: 2, feedDots: 96 },
    ...overrides,
  };
}

const RASTER_LINE_HEADER = [0x1d, 0x76, 0x30, 0x00, 0x30, 0x00, 0x01, 0x00];

test("maps the UI density steps onto goodbye-blink's public profile", () => {
  assert.equal(densityByte(1), 20);
  assert.equal(densityByte(3), 25);
  assert.equal(densityByte(5), 30);
});

test("sends density, copies, then init before the first one-row GS v 0", () => {
  const { prefix, lines, command } = buildHelloBlinkPrintStream(job());
  assert.deepEqual(Array.from(prefix), [
    0x1d, 0x49, 0xf0, 25,
    0x1d, 0x49, 0xf8, 0x02,
    0x1b, 0x40,
  ]);
  assert.equal(lines.length, 2);
  assert.deepEqual(Array.from(command.slice(0, 18)), [
    0x1d, 0x49, 0xf0, 25,
    0x1d, 0x49, 0xf8, 0x02,
    0x1b, 0x40,
    ...RASTER_LINE_HEADER,
  ]);
  assert.deepEqual(Array.from(command.slice(18, 18 + 48)), Array(48).fill(0xa5));
});

test("omits the copy command for a single copy", () => {
  const prefix = buildHelloBlinkPrefix({ density: 3, copies: 1, feedDots: 96 });
  assert.deepEqual(Array.from(prefix), [
    0x1d, 0x49, 0xf0, 25,
    0x1b, 0x40,
  ]);
});

test("emits one GS v 0 command per row with height 1", () => {
  const rowBytes = 48;
  const height = 384;
  const pixels = new Uint8Array(rowBytes * height);
  for (let row = 0; row < height; row += 1) {
    pixels.fill(row & 0xff, row * rowBytes, (row + 1) * rowBytes);
  }
  const { lines, command } = buildHelloBlinkPrintStream(
    job({
      raster: { width: 384, height, rowBytes, pixels },
      options: { density: 3, copies: 1, feedDots: 96 },
    }),
  );

  assert.equal(lines.length, height);
  // prefix (6) + 384 * (8-byte header + 48 pixels) + LABELAT1 (8)
  assert.equal(command.length, 6 + height * (8 + rowBytes) + CMD_TAG_NEXT.length);

  const firstLine = lines[0];
  assert.deepEqual(Array.from(firstLine.slice(6, 14)), RASTER_LINE_HEADER);
  assert.equal(firstLine[14], 0);

  const secondLine = lines[1];
  assert.deepEqual(Array.from(secondLine.slice(0, 8)), RASTER_LINE_HEADER);
  assert.equal(secondLine[8], 1);
  assert.equal(secondLine.length, 8 + rowBytes);
});

test("appends LABELAT1 to the last raster line", () => {
  const { lines, command } = buildHelloBlinkPrintStream(
    job({ options: { density: 3, copies: 1, feedDots: 96 } }),
  );
  const last = lines[lines.length - 1];
  assert.deepEqual(Array.from(last.slice(-CMD_TAG_NEXT.length)), Array.from(CMD_TAG_NEXT));
  assert.deepEqual(
    Array.from(command.slice(-CMD_TAG_NEXT.length)),
    [0x4c, 0x41, 0x42, 0x45, 0x4c, 0x41, 0x54, 0x31],
  );
});

test("print stream bytes do not depend on BLE chunk size", () => {
  const { lines, command } = buildHelloBlinkPrintStream(job());
  const joined = new Uint8Array(lines.reduce((n, line) => n + line.length, 0));
  let offset = 0;
  for (const line of lines) {
    joined.set(line, offset);
    offset += line.length;
  }
  assert.deepEqual(Array.from(command), Array.from(joined));
});

test("rejects a raster wider than the printer maximum", () => {
  assert.throws(
    () =>
      buildHelloBlinkPrintCommands(
        job({
          raster: {
            width: 584,
            height: 1,
            rowBytes: 73,
            pixels: new Uint8Array(73),
          },
        }),
      ),
    /multiple of 8 between 8 and 576/,
  );
});

test("packs the diagnostic test print with MSB-first black bits", async () => {
  const expected = JSON.parse(
    await readFile(new URL("../research/test-print-expected.json", import.meta.url), "utf8"),
  );
  const packed = packTestPrint();
  assert.equal(packed.blackBits, expected.blackBits);
  assert.equal(
    createHash("sha256").update(packed.pixels).digest("hex"),
    expected.sha256,
  );
  assert.equal(Buffer.from(packed.pixels.subarray(0, 48)).toString("hex"), expected.firstRowHex);
  assert.ok(packed.pixels.subarray(16 * 48, 17 * 48).every((byte) => byte === 0xff));
  assert.ok(isTestPrintBlack(0, 0));
  assert.equal(isTestPrintBlack(200, 100), false);

  const rgba = new Uint8Array(WIDTH * HEIGHT * 4);
  for (let y = 0; y < HEIGHT; y += 1) {
    for (let x = 0; x < WIDTH; x += 1) {
      const value = isTestPrintBlack(x, y) ? 0 : 255;
      const index = (y * WIDTH + x) * 4;
      rgba[index] = value;
      rgba[index + 1] = value;
      rgba[index + 2] = value;
      rgba[index + 3] = 255;
    }
  }

  const raster = rgbaToMonochromeRaster(WIDTH, HEIGHT, rgba, true);
  assert.deepEqual(Array.from(raster.pixels), Array.from(packed.pixels));

  const { command } = buildHelloBlinkPrintStream(
    job({
      raster,
      options: { density: 3, copies: 1, feedDots: 96 },
    }),
  );
  const summary = summarizeHelloBlinkPayload(command, raster);
  assert.equal(summary.prefixHex, expected.copies1PrefixHex);
  assert.equal(summary.blackBits, expected.blackBits);
  assert.equal(summary.height, HEIGHT);
  assert.equal(summary.lines, HEIGHT);
});
