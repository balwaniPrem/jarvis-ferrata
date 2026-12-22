import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { apply, defaultPolicy, loadPolicy, PolicyError, validate } from "../src/policy.ts";
import { tmp } from "./helpers.ts";

function env(user?: unknown, managed?: unknown) {
  const home = tmp(), m = join(tmp(), "managed.json");
  if (user !== undefined) writeFileSync(join(home, "policy.json"), JSON.stringify(user));
  if (managed !== undefined) writeFileSync(m, JSON.stringify(managed));
  mkdirSync(home, { recursive: true });
  return { JARVIS_HOME: home, JARVIS_MANAGED_POLICY: m };
}

test("defaults: the fixed waits, password managers hidden, a small command list", () => {
  const p = loadPolicy(env());
  assert.deepEqual(p.alwaysWait, ["send", "delete", "pay", "submit", "post", "approve", "password", "quit", "logout", "close", "shortcut", "screen", "run_shortcut", "mcp"]);
  assert.ok(p.hiddenApps.includes("1Password"));
  assert.deepEqual(p.allowedCommands.map((c) => c.name), ["date", "list-downloads"]);
});

test("a person's file cannot remove the built-in waits", () => {
  const p = loadPolicy(env({ alwaysWait: ["scroll"] }));
  for (const k of ["send", "delete", "pay", "submit", "post", "approve", "password", "scroll"]) assert.ok(p.alwaysWait.includes(k as never), k);
});

test("the managed policy only tightens", () => {
  const p = loadPolicy(env({ allowedApps: ["TextEdit", "Mail", "Safari"], hiddenApps: ["Notes"] }, { allowedApps: ["TextEdit", "Mail"], hiddenApps: ["Messages"], alwaysWait: ["open_app"], activity: { sites: false } }));
  assert.deepEqual(p.allowedApps, ["TextEdit", "Mail"]);
  assert.ok(p.hiddenApps.includes("Notes") && p.hiddenApps.includes("Messages"));
  assert.ok(p.alwaysWait.includes("open_app"));
  assert.equal(p.activity.sites, false);
  // A managed file cannot widen what the person allowed.
  const q = loadPolicy(env({ allowedApps: ["TextEdit"] }, { allowedApps: ["TextEdit", "Terminal"] }));
  assert.deepEqual(q.allowedApps, ["TextEdit"]);
});

test("a locked managed policy ignores the person's file", () => {
  const p = loadPolicy(env({ allowedCommands: [{ name: "x", program: "/bin/echo" }] }, { locked: true, allowedCommands: [] }));
  assert.deepEqual(p.allowedCommands, []);
  assert.ok(p.sources.every((s) => !s.includes("policy.json") || s.includes("managed")));
});

test("bad files are refused with the reason, never half-read", () => {
  assert.throws(() => validate({ alwaysWait: ["sometimes"] }, "x"), PolicyError);
  assert.throws(() => validate({ allowedCommands: [{ name: "sh", program: "sh" }] }, "x"), /absolute path/);
  assert.throws(() => validate({ allowedCommands: [{ name: "Bad Name", program: "/bin/ls" }] }, "x"), /lowercase/);
  assert.throws(() => validate({ surprise: 1 }, "x"), /unknown setting/);
  assert.throws(() => validate([], "x"), /object/);
  const e = env();
  writeFileSync(join(e.JARVIS_HOME, "policy.json"), "{not json");
  assert.throws(() => loadPolicy(e), /not valid JSON/);
});

test("apply records where each layer came from", () => {
  const p = apply(defaultPolicy(), { hiddenApps: ["Slack"] }, "test", false);
  assert.deepEqual(p.sources, ["built-in defaults", "test"]);
});
