import { copyFile, mkdir } from "node:fs/promises";
import { build } from "esbuild";

await mkdir("dist", { recursive: true });

await build({
  entryPoints: {
    "content-script": "src/content-script.ts",
    "service-worker": "src/service-worker.ts",
    "popup": "src/popup.ts",
  },
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "chrome110",
  outdir: "dist",
});

await copyFile("manifest.json", "dist/manifest.json");
await copyFile("popup.html", "dist/popup.html");
await copyFile("popup.css", "dist/popup.css");
await mkdir("dist/icons", { recursive: true });
for (const size of [16, 32, 48, 128]) {
  await copyFile(
    `icons/goalie-${size}.png`,
    `dist/icons/goalie-${size}.png`,
  );
}
