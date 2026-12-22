/** The Jarvis icon. (The file name is from round 2; src/ui/ready.ts is unused and listed for removal.) */
import { test } from "node:test";
import assert from "node:assert/strict";

test("the Jarvis icon: the viewfinder seal fused into the Ferrata mark, as the owner specified", async () => {
  const { appIconSvg, seal, SEAL_PATHS } = await import("../src/ui/theme.ts");
  for (const d of ["M2 5 V2 H5", "M9 2 H12 V5", "M12 9 V12 H9", "M5 12 H2 V9"]) assert.ok(SEAL_PATHS.includes(`d="${d}"`), d);
  assert.match(SEAL_PATHS, /<rect x="5.6" y="5.6" width="2.8" height="2.8"\/>/);
  assert.match(seal(), /stroke-width="1.6" stroke-linecap="butt" stroke-linejoin="miter"/);
  const icon = appIconSvg(64);
  assert.match(icon, /<rect width="64" height="64" fill="#111111"\/>/);
  assert.match(icon, /<rect x="38" y="38" width="22" height="22" fill="#FFFFFF" stroke="#111111" stroke-width="2"\/>/);
  assert.ok(!/rx=|ry=/.test(icon), "sharp corners");
  const { readFileSync } = await import("node:fs");
  assert.equal(readFileSync(new URL("../assets/icon/jarvis.svg", import.meta.url), "utf8").trim(), appIconSvg(256));
});
