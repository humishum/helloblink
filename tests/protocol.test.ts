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
  buildHelloBlinkFeed,
  buildHelloBlinkDensityDiagnosticCommand,
  buildHelloBlinkReferenceDiagnosticCommand,
  buildHelloBlinkRasterCommand,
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

test("encodes the HelloBlink density, copy, init, and GS v 0 headers", () => {
  const command = buildHelloBlinkRasterCommand(job());
  assert.deepEqual(Array.from(command.slice(0, 18)), [
    0x1b, 0x40,
    0x1d, 0x49, 0xf0, 0x0f,
    0x1d, 0x49, 0xf8, 0x02,
    0x1d, 0x76, 0x30, 0x00,
    0x30, 0x00, 0x02, 0x00,
  ]);
  assert.equal(command.length, 18 + 96);
  assert.deepEqual(Array.from(command.slice(18)), Array(96).fill(0xa5));
});

test("omits the copy command for a single copy", () => {
  const command = buildHelloBlinkRasterCommand(job({ options: { density: 3, copies: 1, feedDots: 96 } }));
  assert.deepEqual(Array.from(command.slice(0, 14)), [
    0x1b, 0x40,
    0x1d, 0x49, 0xf0, 0x0f,
    0x1d, 0x76, 0x30, 0x00,
    0x30, 0x00, 0x02, 0x00,
  ]);
});

test("uses the vendor app's normal four-line final feed", () => {
  assert.deepEqual(Array.from(buildHelloBlinkFeed(96)), [0x0a, 0x0a, 0x0a, 0x0a]);
});

test("builds the reference project's init, raster, and feed sequence", () => {
  const diagnostic = buildHelloBlinkReferenceDiagnosticCommand(128);
  const feedOffset = diagnostic.rasterCommand.length;

  assert.deepEqual(Array.from(diagnostic.rasterCommand.slice(0, 10)), [
    0x1b, 0x40, 0x1d, 0x76, 0x30, 0x00, 0x30, 0x00, 0x80, 0x00,
  ]);
  assert.deepEqual(Array.from(diagnostic.command.slice(feedOffset)), [
    0x1b, 0x64, 0x04, 0x0a, 0x0a, 0x0a,
  ]);
});

test("builds all density diagnostic arms as 64-row raster jobs", () => {
  const defaultArm = buildHelloBlinkDensityDiagnosticCommand("default");
  const public25 = buildHelloBlinkDensityDiagnosticCommand("public25");
  const current15 = buildHelloBlinkDensityDiagnosticCommand("current15");

  assert.equal(defaultArm.command.length, 2 + 8 + 48 * 64);
  assert.deepEqual(Array.from(defaultArm.command.slice(0, 10)), [
    0x1b, 0x40, 0x1d, 0x76, 0x30, 0x00, 0x30, 0x00, 0x40, 0x00,
  ]);
  assert.deepEqual(Array.from(public25.command.slice(0, 14)), [
    0x1b, 0x40, 0x1d, 0x49, 0xf0, 25, 0x1d, 0x76, 0x30, 0x00, 0x30, 0x00, 0x40, 0x00,
  ]);
  assert.deepEqual(Array.from(current15.command.slice(0, 14)), [
    0x1b, 0x40, 0x1d, 0x49, 0xf0, 15, 0x1d, 0x76, 0x30, 0x00, 0x30, 0x00, 0x40, 0x00,
  ]);
  assert.ok(defaultArm.raster.pixels.some((byte) => byte !== 0));

  const fullHeight = buildHelloBlinkDensityDiagnosticCommand("current15", 384);
  assert.equal(fullHeight.command.length, 14 + 48 * 384);
  assert.deepEqual(Array.from(fullHeight.command.slice(0, 14)), [
    0x1b, 0x40, 0x1d, 0x49, 0xf0, 15, 0x1d, 0x76, 0x30, 0x00, 0x30, 0x00, 0x80, 0x01,
  ]);
  assert.equal(buildHelloBlinkDensityDiagnosticCommand("current15", 128).raster.height, 128);
});

test("rejects a raster with the wrong print-head width", () => {
  assert.throws(
    () =>
      buildHelloBlinkRasterCommand(
        job({
          raster: {
            width: 576,
            height: 1,
            rowBytes: 72,
            pixels: new Uint8Array(72),
          },
        }),
      ),
    /exactly 384 pixels wide/,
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

  const command = buildHelloBlinkRasterCommand(
    job({
      raster,
      options: { density: 3, copies: 1, feedDots: 96 },
    }),
  );
  const summary = summarizeHelloBlinkPayload(command, raster);
  assert.equal(summary.prefixHex, expected.copies1PrefixHex);
  assert.equal(summary.blackBits, expected.blackBits);
  assert.equal(summary.height, HEIGHT);
});
