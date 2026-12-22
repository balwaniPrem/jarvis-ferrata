import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { McpServer, TOOLS } from "../src/mcp/server.ts";
import { Demo } from "../src/models/demo.ts";
import { fake, policy, store, tmp } from "./helpers.ts";

const server = (live = false, p = fake(), ask = async () => true) => new McpServer({ platform: p, policy: policy(), store: store(), live, model: async () => new Demo(), ask });
const call = (s: McpServer, name: string, args: Record<string, unknown> = {}, id = 1) => s.handle({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }) as Promise<{ result: { content: { type: string; text?: string }[]; isError: boolean } }>;

test("initialize and tools/list", async () => {
  const s = server();
  const init = await s.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } }) as { result: { protocolVersion: string; serverInfo: { name: string }; capabilities: unknown } };
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.equal(init.result.serverInfo.name, "jarvis");
  assert.equal(await s.handle({ jsonrpc: "2.0", method: "notifications/initialized" }), null);
  const list = await s.handle({ jsonrpc: "2.0", id: 2, method: "tools/list" }) as { result: { tools: { name: string; inputSchema: unknown }[] } };
  assert.deepEqual(list.result.tools.map((t) => t.name), ["screenshot", "screen_elements", "click", "type", "key", "scroll", "open_app", "activity_summary", "run_task"]);
  for (const t of list.result.tools) assert.equal((t.inputSchema as { type: string }).type, "object");
  const bad = await s.handle({ jsonrpc: "2.0", id: 3, method: "nope" }) as { error: { code: number } };
  assert.equal(bad.error.code, -32601);
});

test("dry run by default: a tool call says what it would do and does nothing", async () => {
  const p = fake();
  const s = server(false, p);
  const r = await call(s, "click", { element: 1 });
  assert.equal(r.result.isError, true, "element numbers need a look first");
  await call(s, "screen_elements");
  const r2 = await call(s, "click", { element: 1 });
  assert.match(r2.result.content[0]!.text!, /Dry run\. Would ask you first/);
  const r3 = await call(s, "type", { text: "hello" });
  assert.match(r3.result.content[0]!.text!, /Dry run\. Would run/);
  assert.equal(p.actions.length, 0);
});

test("live: every tool goes through the gate; the person, not the model, answers", async () => {
  const p = fake();
  let asked = 0;
  const s = server(true, p, async () => { asked++; return false; });
  await s.startWatching();
  await call(s, "screenshot");
  const send = await call(s, "click", { element: 1 });
  assert.equal(send.result.isError, true);
  assert.equal(asked, 1);
  assert.equal(p.actions.length, 0);
  const bold = await call(s, "click", { element: 2 });
  assert.equal(bold.result.isError, false);
  assert.deepEqual(p.actions.map((a) => a.op), ["click"]);
  const run = await call(s, "open_app", { name: "1Password" });
  assert.equal(run.result.isError, true);
});

test("live: Esc twice stops acting tools; the person's input pauses them", async () => {
  const p = fake();
  const s = server(true, p);
  await s.startWatching();
  p.emit({ t: "stop" });
  assert.match((await call(s, "key", { keys: "cmd+b" })).result.content[0]!.text!, /Stopped/);
  const s2 = server(true, p);
  await s2.startWatching();
  p.emit({ t: "input", kind: "key" });
  assert.match((await call(s2, "key", { keys: "cmd+b" })).result.content[0]!.text!, /Paused/);
  assert.equal(p.actions.length, 0);
});

test("live: refused when the keyboard and mouse cannot be watched", async () => {
  const p = fake();
  p.canWatch = false;
  const s = server(true, p);
  await s.startWatching();
  const r = await call(s, "scroll", { direction: "down" });
  assert.equal(r.result.isError, true);
  assert.equal(p.actions.length, 0);
});

test("screenshot returns an image and the screen's elements; activity summary and run_task work", async () => {
  const s = server();
  const shot = await call(s, "screenshot");
  assert.equal(shot.result.content[0]!.type, "image");
  assert.match(shot.result.content[1]!.text!, /#1 AXButton "Send"/);
  const act = await call(s, "activity_summary", { date: "2026-12-19" });
  assert.match(act.result.content[0]!.text!, /Nothing was recorded/);
  const task = await call(s, "run_task", { task: "open TextEdit", mode: "drive" });
  assert.match(task.result.content[0]!.text!, /server is in dry run/);
});

test("over standard input and output: initialize, tools/list and a dry-run tool call", async () => {
  const child = spawn(process.execPath, ["src/main.ts", "mcp"], { env: { ...process.env, JARVIS_HOME: tmp(), JARVIS_PLATFORM: "fake", JARVIS_MANAGED_POLICY: `${tmp()}/none.json` }, stdio: ["pipe", "pipe", "pipe"] });
  const lines: string[] = [];
  let buf = "";
  child.stdout.on("data", (b: Buffer) => { buf += b; let i; while ((i = buf.indexOf("\n")) >= 0) { lines.push(buf.slice(0, i)); buf = buf.slice(i + 1); } });
  const msgs = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "key", arguments: { keys: "cmd+s" } } },
  ];
  child.stdin.end(msgs.map((m) => JSON.stringify(m)).join("\n") + "\n");
  await new Promise((r) => child.on("exit", r));
  const out = lines.map((l) => JSON.parse(l));
  assert.equal(out.length, 3, "one reply for each request, none for the notification, nothing else on standard output");
  assert.equal(out[0].result.serverInfo.name, "jarvis");
  assert.equal(out[1].result.tools.length, TOOLS.length);
  assert.match(out[2].result.content[0].text, /^Dry run\./);
});
