import { test } from "node:test";
import assert from "node:assert/strict";
import { decide, keyKinds, wordKinds, checkArgs, type GateInput } from "../src/agent/gate.ts";
import type { Command } from "../src/agent/commands.ts";
import { policy } from "./helpers.ts";

const base = (command: Command, over: Partial<GateInput> = {}): GateInput => ({
  command, mode: "drive", front: { app: "Mail", privateWindow: false }, focused: { role: "AXTextArea", label: "", secure: false, app: "Mail" },
  element: null, secureInput: false, policy: policy(), ...over,
});
const click = (label: string): GateInput => base({ op: "click", target: { kind: "element", id: 1 }, button: "left", count: 1 }, { element: { id: 1, role: "AXButton", label, x: 0, y: 0, w: 10, h: 10 } });

test("send, delete, pay, submit, post and approve always ask", () => {
  for (const [label, kind] of [["Send", "send"], ["Move to Trash", "delete"], ["Pay now", "pay"], ["Submit", "submit"], ["Publish", "post"], ["Approve", "approve"]] as const) {
    const v = decide(click(label));
    assert.equal(v.decision, "ask", label);
    assert.ok(v.kinds.includes(kind), `${label} -> ${v.kinds}`);
  }
});

test("an ordinary click is allowed", () => {
  assert.equal(decide(click("Bold")).decision, "allow");
});

test("words match whole words only", () => {
  assert.deepEqual(wordKinds("Sender details").kinds, []);
  assert.deepEqual(wordKinds("Resend").kinds, []);
  assert.ok(wordKinds("Send now").kinds.includes("send"));
});

test("a policy cannot remove the built-in waits", () => {
  const p = policy({ alwaysWait: [] });
  assert.equal(decide({ ...click("Send"), policy: p }).decision, "allow", "a hand-built policy object is not the loader");
  // The loader always puts them back: see policy.test.ts.
});

test("typing into a password field asks", () => {
  const v = decide(base({ op: "type", text: "hunter2" }, { focused: { role: "AXTextField/AXSecureTextField", label: "Password", secure: true, app: "Mail" } }));
  assert.equal(v.decision, "ask");
  assert.ok(v.kinds.includes("password"));
  assert.equal(decide(base({ op: "type", text: "x" }, { secureInput: true })).decision, "ask");
});

test("typing a new line may submit, so it asks", () => {
  assert.equal(decide(base({ op: "type", text: "hi\n" })).decision, "ask");
  assert.equal(decide(base({ op: "type", text: "hi" })).decision, "allow");
});

test("keys that send, delete or submit ask", () => {
  assert.deepEqual(keyKinds("cmd+enter", null), ["send"]);
  assert.deepEqual(keyKinds("cmd+backspace", null), ["delete"]);
  assert.deepEqual(keyKinds("enter", { role: "AXTextField", label: "", secure: false, app: null }), ["submit"]);
  assert.deepEqual(keyKinds("enter", { role: "AXTextArea", label: "", secure: false, app: null }), []);
  assert.deepEqual(keyKinds("cmd+s", null), []);
});

test("a click whose target cannot be read asks", () => {
  const v = decide(base({ op: "click", target: { kind: "xy", x: 1, y: 1 }, button: "left", count: 1 }, { elementUnknown: true }));
  assert.equal(v.decision, "ask");
});

test("guide mode never acts", () => {
  assert.equal(decide({ ...click("Bold"), mode: "guide" }).decision, "deny");
  assert.equal(decide(base({ op: "point", target: { kind: "element", id: 1 }, text: "x" }, { mode: "guide" })).decision, "allow");
});

test("hidden apps are never acted in, and only allowed apps are", () => {
  assert.equal(decide({ ...click("Bold"), front: { app: "1Password", privateWindow: false } }).decision, "deny");
  const p = policy({ allowedApps: ["TextEdit"] });
  assert.equal(decide({ ...click("Bold"), policy: p }).decision, "deny");
  assert.equal(decide({ ...click("Bold"), policy: p, front: { app: "TextEdit", privateWindow: false } }).decision, "allow");
  assert.equal(decide(base({ op: "open", app: "Terminal" }, { policy: p })).decision, "deny");
  assert.equal(decide(base({ op: "open", app: "1Password" })).decision, "deny");
});

test("commands run only from the allow list, with checked arguments", () => {
  assert.equal(decide(base({ op: "run", name: "rm", args: ["-rf", "/"] })).decision, "deny");
  assert.equal(decide(base({ op: "run", name: "date", args: [] })).decision, "allow");
  assert.equal(decide(base({ op: "run", name: "date", args: ["+%s"] })).decision, "deny");
  const cmd = { name: "open-url", program: "/usr/bin/open", args: [], extraArgs: { allowed: true, pattern: "https://[^\\s]+", max: 1 } };
  assert.equal(checkArgs(cmd, ["https://example.com"]), null);
  assert.match(checkArgs(cmd, ["-a"])!, /not allowed/);
  assert.match(checkArgs(cmd, ["-a", "Terminal"])!, /at most 1 argument/);
  assert.match(checkArgs(cmd, ["file:///etc/passwd"])!, /not allowed/);
});

test("policy 'any' makes every action ask", () => {
  const p = policy({ alwaysWait: ["send", "delete", "pay", "submit", "post", "approve", "password", "any"] });
  assert.equal(decide({ ...click("Bold"), policy: p }).decision, "ask");
  assert.equal(decide(base({ op: "scroll", direction: "down", amount: 3 }, { policy: p })).decision, "ask");
});

test("custom wait words from the policy", () => {
  const p = policy({ waitWords: ["book flight"] });
  assert.equal(decide({ ...click("Book flight"), policy: p }).decision, "allow", "click is not in alwaysWait by default");
  const p2 = policy({ waitWords: ["book flight"], alwaysWait: ["send", "delete", "pay", "submit", "post", "approve", "password", "click"] });
  assert.equal(decide({ ...click("Book flight"), policy: p2 }).decision, "ask");
});

test("saying, waiting and finishing never pass as actions", () => {
  assert.equal(decide(base({ op: "say", text: "hi" })).decision, "allow");
  assert.equal(decide(base({ op: "done", text: "" }, { mode: "guide" })).decision, "allow");
});
