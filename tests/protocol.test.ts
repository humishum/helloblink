import assert from "node:assert/strict";
import test from "node:test";
import type { PrinterJob } from "../lib/printer/client";
import {
  buildHelloBlinkFeed,
  buildHelloBlinkRasterCommand,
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
    0x1d, 0x49, 0xf0, 0x0f,
    0x1d, 0x49, 0xf8, 0x02,
    0x1b, 0x40,
    0x1d, 0x76, 0x30, 0x00,
    0x30, 0x00, 0x02, 0x00,
  ]);
  assert.equal(command.length, 18 + 96);
  assert.deepEqual(Array.from(command.slice(18)), Array(96).fill(0xa5));
});

test("uses the vendor app's normal four-line final feed", () => {
  assert.deepEqual(Array.from(buildHelloBlinkFeed(96)), [0x0a, 0x0a, 0x0a, 0x0a]);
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
