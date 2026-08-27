import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

async function prerender() {
  const workerPath = resolve(process.cwd(), "dist/server/index.js");
  const workerUrl = pathToFileURL(workerPath);
  workerUrl.searchParams.set("prerender", `${Date.now()}`);

  const { default: worker } = await import(workerUrl.href);

  const response = await worker.fetch(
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

  if (!response.ok) {
    throw new Error(`Prerender failed with status ${response.status}`);
  }

  const html = await response.text();
  const outputPath = resolve(process.cwd(), "dist/client/index.html");
  await writeFile(outputPath, html, "utf8");
  console.log(`✓ Prerendered static HTML to ${outputPath} (${html.length} bytes)`);
}

prerender().catch((err) => {
  console.error("Prerender error:", err);
  process.exit(1);
});
