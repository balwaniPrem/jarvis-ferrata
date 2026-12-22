/** Rules the source itself must keep. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, posix } from "node:path";

const ROOT = join(import.meta.dirname, "..");
function files(dir: string, exts: RegExp): string[] {
  const out: string[] = [];
  for (const f of readdirSync(join(ROOT, dir))) {
    // Forward slashes on every system, so the paths below compare the same on Windows.
    const p = posix.join(dir, f);
    if (["node_modules", "build", ".build", "dist", ".git"].includes(f)) continue;
    if (statSync(join(ROOT, p)).isDirectory()) out.push(...files(p, exts)); else if (exts.test(f)) out.push(p);
  }
  return out;
}
const src = files("src", /\.ts$/);
const everything = [...src, ...files("native", /\.(swift|ps1|py)$/), ...files("tray", /\.(swift|ps1|py)$/), ...files("packaging", /./), ...files("scripts", /\.(mjs|sh)$/), "README.md", "PRIVACY.md", "SECURITY.md", "CONTRIBUTING.md"];

test("no runtime dependencies", () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  assert.equal(pkg.dependencies, undefined);
});

test("no em dashes in any copy", () => {
  for (const f of everything) assert.ok(!readFileSync(join(ROOT, f), "utf8").includes("—"), f);
});

test("no shell: programs are run directly", () => {
  for (const f of src) {
    const s = readFileSync(join(ROOT, f), "utf8");
    assert.ok(!/shell:\s*true/.test(s), f);
    assert.ok(!/(^|[^.\w])exec(Sync)?\(/m.test(s), f);
    assert.ok(!/["']\/bin\/(ba|z)?sh["']/.test(s), f);
  }
});

test("no network call to Ferrata: the only Ferrata address is the contact link", () => {
  for (const f of src) {
    const s = readFileSync(join(ROOT, f), "utf8");
    for (const m of s.matchAll(/https?:\/\/[^\s"'`)]*ferratalabs[^\s"'`)]*/g)) assert.equal(m[0], "https://ferratalabs.ai/contact/?utm_source=jarvis&utm_medium=product&utm_campaign=parallax", `${f}: ${m[0]}`);
  }
  // fetch is used only by the model clients and speech, and by the setup page's own script, which posts to 127.0.0.1.
  const fetchers = src.filter((f) => /\bfetch\(/.test(readFileSync(join(ROOT, f), "utf8")));
  // running.ts asks the menu bar app's own agent, at the 127.0.0.1 address it wrote in agent.json.
  assert.deepEqual(fetchers.sort(), ["src/models/http.ts", "src/models/speech.ts", "src/running.ts", "src/ui/onboarding.ts", "src/ui/panel.ts", "src/voice/speak.ts"].sort());
  assert.match(readFileSync(join(ROOT, "src/running.ts"), "utf8"), /\^http:\\\/\\\/127\\\.0\\\.0\\\.1/);
  // The setup page's own requests are all relative: to the 127.0.0.1 server that served it.
  for (const f of ["src/ui/onboarding.ts", "src/ui/panel.ts"]) for (const m of readFileSync(join(ROOT, f), "utf8").matchAll(/\bfetch\(\s*([^,)]+)/g)) assert.match(m[1]!, /^'\/api\/|^u$/, m[0]);
});

test("no window titles, clipboard or keystroke logging in the platform layer", () => {
  for (const f of [...src.filter((x) => x.startsWith("src/platform")), "native/macos/Helper/main.swift", "native/macos/Helper/Background.swift", "src/agent/observe.ts", "src/apps/catalog.ts"]) {
    const s = readFileSync(join(ROOT, f), "utf8");
    assert.ok(!/NSPasteboard|pbpaste|Get-Clipboard|xclip|xsel|clipboard\(/i.test(s), `${f}: clipboard`);
    assert.ok(!/name of (front )?window|kCGWindowName|MainWindowTitle|GetWindowText\b/.test(s), `${f}: window titles`);
  }
});

test("no secrets or internal names in the repository", () => {
  for (const f of everything) {
    const s = readFileSync(join(ROOT, f), "utf8");
    assert.ok(!/sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|BEGIN (RSA|EC|OPENSSH) PRIVATE/.test(s), f);
    assert.ok(!/GrokBot|lvh\.me|ferrata\.local|tenant-secrets/i.test(s), f);
  }
});
