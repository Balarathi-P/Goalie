import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("packages the pixel mascot as Chrome extension and toolbar icons", () => {
  const manifest = JSON.parse(readFileSync("dist/manifest.json", "utf8"));
  const requiredIcons = {
    ...manifest.icons,
    ...manifest.action.default_icon,
  };
  const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  assert.deepEqual(Object.keys(manifest.icons).sort(), ["128", "16", "32", "48"]);
  assert.deepEqual(Object.keys(manifest.action.default_icon).sort(), ["16", "32"]);

  for (const [size, path] of Object.entries(requiredIcons)) {
    const image = readFileSync(`dist/${path}`);
    assert.deepEqual(image.subarray(0, 8), pngSignature);
    assert.equal(image.readUInt32BE(16), Number(size));
    assert.equal(image.readUInt32BE(20), Number(size));
  }
});
