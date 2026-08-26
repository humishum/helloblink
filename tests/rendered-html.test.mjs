import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import test from "node:test";

const projectRoot = new URL("../", import.meta.url);

async function render() {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  const { default: worker } = await import(workerUrl.href);

  return worker.fetch(
    new Request("http://localhost/", {
      headers: { accept: "text/html" },
    }),
    {
      ASSETS: {
        fetch: async () => new Response("Not found", { status: 404 }),
      },
    },
    {
      waitUntil() {},
      passThroughOnException() {},
    },
  );
}

test("server-renders the local Blink editor", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);

  const html = await response.text();
  assert.match(html, /<title>Blink Studio — Local Pocket Printer<\/title>/i);
  assert.match(html, /Make something/);
  assert.match(html, /Upload image/);
  assert.match(html, /Print now/);
  assert.match(html, /HB-6A43/);
  assert.match(html, /26:00:01:03:6A:43/);
  assert.doesNotMatch(html, /codex-preview|react-loading-skeleton/i);
});

test("keeps drawing and printer transport concerns separated", async () => {
  const [page, layout, printerClient, webBluetooth, packageJson] = await Promise.all([
    readFile(new URL("../app/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../lib/printer/client.ts", import.meta.url), "utf8"),
    readFile(new URL("../lib/printer/web-bluetooth.ts", import.meta.url), "utf8"),
    readFile(new URL("../package.json", import.meta.url), "utf8"),
  ]);

  assert.match(page, /^"use client";/);
  assert.match(page, /<canvas/);
  assert.match(page, /accept="image\/\*"/);
  assert.match(page, /canvasToMonochromeRaster/);
  assert.match(page, /subscribePrinterDiagnostics/);
  assert.doesNotMatch(page, /fetch\(|\/api\//);

  assert.match(printerClient, /configurePrinterTransport/);
  assert.match(printerClient, /MSB-first/);
  assert.match(printerClient, /if \(!diagnostics\.connected\)/);
  assert.match(webBluetooth, /49535343-fe7d-4ae5-8fa9-9fafd205e455/i);
  assert.match(webBluetooth, /namePrefix:\s*target\.namePrefix/);
  assert.match(webBluetooth, /device\.name !== target\.name/);
  assert.match(webBluetooth, /writeValueWithoutResponse/);
  assert.match(webBluetooth, /0x1d, 0x76, 0x30, 0x00/);
  assert.match(layout, /title:\s*"Blink Studio — Local Pocket Printer"/);
  assert.doesNotMatch(packageJson, /react-loading-skeleton/);

  await assert.rejects(access(new URL("app/_sites-preview", projectRoot)));
});
