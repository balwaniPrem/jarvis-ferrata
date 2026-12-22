import { test } from "node:test";
import assert from "node:assert/strict";
import { MacKeychain, SecretTool, SERVICE } from "../src/secrets.ts";
import { fakeSys } from "./helpers.ts";

const KEY = "sk-ant-api03-abcdefghijklmnop";

test("macOS: the key goes to `security` on standard input, never in the arguments", async () => {
  const { sys, calls } = fakeSys(() => ({ ok: true }));
  await new MacKeychain(sys).set("anthropic", KEY);
  assert.equal(calls[0]!.cmd, "/usr/bin/security");
  assert.deepEqual(calls[0]!.args, ["-i"]);
  assert.ok(!calls[0]!.args.join(" ").includes(KEY));
  assert.ok(calls[0]!.input!.includes(KEY) && calls[0]!.input!.includes(`-s ${SERVICE}`));
});

test("macOS: reading a key", async () => {
  const { sys, calls } = fakeSys(() => ({ ok: true, out: `${KEY}\n` }));
  assert.equal(await new MacKeychain(sys).get("openai"), KEY);
  assert.deepEqual(calls[0]!.args, ["find-generic-password", "-s", SERVICE, "-a", "openai", "-w"]);
  const missing = fakeSys(() => ({ ok: false }));
  assert.equal(await new MacKeychain(missing.sys).get("openai"), null);
});

test("anything that is not key-shaped is refused before it goes anywhere", async () => {
  const { sys, calls } = fakeSys(() => ({ ok: true }));
  const k = new MacKeychain(sys);
  await assert.rejects(k.set("anthropic", 'abc" -w evil'), /does not look like an API key/);
  await assert.rejects(k.set("anthropic", "has space in it"), /does not look like/);
  await assert.rejects(k.set("../x", KEY), /not a provider/);
  assert.equal(calls.length, 0);
});

test("Linux: secret-tool takes the key on standard input", async () => {
  const { sys, calls } = fakeSys(() => ({ ok: true }));
  await new SecretTool(sys).set("gemini", KEY);
  assert.ok(!calls[0]!.args.includes(KEY));
  assert.equal(calls[0]!.input, KEY);
});
