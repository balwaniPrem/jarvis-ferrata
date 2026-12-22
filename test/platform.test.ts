import { test } from "node:test";
import assert from "node:assert/strict";
import { MacOS, browserScript, parseBrowserFront, parseIdleSeconds, toElements } from "../src/platform/macos.ts";
import { xdotoolCombo, xtestIds } from "../src/platform/linux.ts";
import { domainOf, normalizeCombo } from "../src/platform/types.ts";
import { fakeSys } from "./helpers.ts";

test("domains only: no path, query, fragment or sign-in details", () => {
  assert.equal(domainOf("https://user:pw@www.Example.com/a/b?q=1#x"), "example.com");
  assert.equal(domainOf("file:///etc/passwd"), null);
  assert.equal(domainOf("missing value"), null);
});

test("browsers: site and private mode, read from what they printed", () => {
  assert.deepEqual(parseBrowserFront("Google Chrome", "incognito, https://a.example/x"), { domain: "a.example", privateWindow: true });
  assert.deepEqual(parseBrowserFront("Arc", "false, https://b.example/"), { domain: "b.example", privateWindow: false });
  assert.deepEqual(parseBrowserFront("Safari", "https://c.example/"), { domain: "c.example", privateWindow: null });
  assert.match(browserScript("Google Chrome"), /mode of front window/);
});

test("idle time and elements", () => {
  assert.equal(parseIdleSeconds('"HIDIdleTime" = 5000000000'), 5);
  const els = toElements([{ role: "AXTextField/AXSecureTextField", label: "Password", value: "hunter2", x: 1, y: 2, w: 3, h: 4 }, { role: "AXButton", label: "OK", x: 0, y: 0, w: 1, h: 1 }, { nope: true }]);
  assert.equal(els.length, 2);
  assert.equal(els[0]!.secure, true);
  assert.equal(els[0]!.value, undefined, "a password field's value is dropped even if a helper sent one");
  assert.equal(els[1]!.id, 2);
});

test("macOS: typed text goes to the helper on standard input, never in its arguments", async () => {
  const { sys, calls } = fakeSys(() => ({ ok: true, out: '{"ok":true}' }));
  await new MacOS(sys, "/x/jarvis-helper").type("my secret text");
  assert.deepEqual(calls[0]!.args, ["type"]);
  assert.equal(calls[0]!.input, "my secret text");
});

test("macOS: a helper refusal becomes a plain-words reason", async () => {
  const { sys } = fakeSys(() => ({ ok: false, out: '{"error":"Accessibility is not allowed for this program."}' }));
  await assert.rejects(new MacOS(sys, "/x/h").click(1, 1, { button: "left", count: 1 }), /System Settings, Privacy & Security, Accessibility/);
});

test("macOS: private windows are only asked of browsers already running", async () => {
  const { sys, calls } = fakeSys((cmd) => (cmd === "/x/h" ? { out: '{"apps":["Finder","Google Chrome"]}' } : { out: "1" }));
  assert.deepEqual(await new MacOS(sys, "/x/h").privateApps(), ["Google Chrome"]);
  assert.equal(calls.filter((c) => c.cmd === "/usr/bin/osascript").length, 1);
});

test("key combinations", () => {
  assert.equal(normalizeCombo("Shift+Command+T"), "cmd+shift+t");
  assert.equal(normalizeCombo("return"), "enter");
  assert.equal(xdotoolCombo("cmd+enter"), "ctrl+Return");
  assert.deepEqual([...xtestIds("⎜   ↳ Virtual core XTEST pointer              	id=4	[slave  pointer  (2)]\n↳ Mouse id=9")], ["4"]);
});
