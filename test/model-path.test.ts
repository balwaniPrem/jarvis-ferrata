/** Acceptance 18: every request goes to the model, and only the model's steps act on the screen. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync, existsSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { request } from "node:http";
import { runTask } from "../src/agent/loop.ts";
import { parse, ACTING } from "../src/agent/commands.ts";
import { Demo } from "../src/models/demo.ts";
import type { ChatRequest, Model } from "../src/models/types.ts";
import { dayOf } from "../src/activity/store.ts";
import { fake, policy, store, tmp } from "./helpers.ts";

/** Wraps a model: counts calls and remembers every command line it returned. */
class Counting implements Model {
  readonly provider = "demo" as const; readonly model = "counting"; readonly host = null;
  calls = 0; answers: string[] = [];
  private readonly inner: Model;
  constructor(inner: Model) { this.inner = inner; }
  async complete(req: ChatRequest) { this.calls++; const a = await this.inner.complete(req); this.answers.push(a); return a; }
  get lines() { return this.answers.flatMap((a) => a.split("\n")); }
}

test("every task calls the model, and every action on the screen is one the model returned", async () => {
  for (const task of ["open Finder", "let's go", "show my activity", "hi", "open TextEdit, then type hello"]) {
    const p = fake(), m = new Counting(new Demo());
    const jarvisCalls: string[] = [];
    await runTask({ task, mode: "drive", model: m, platform: p, policy: policy(), store: store(), ask: async () => true, answer: async () => "open Finder", sleep: async () => {}, jarvis: async (w) => { jarvisCalls.push(w); return "ok"; } });
    assert.ok(m.calls >= 1, `${task}: the model was asked`);
    // Each answer read the way the loop reads it.
    const fromModel = m.answers.flatMap((a) => parse(a).commands).filter((c) => ACTING.has(c.op) || c.op === "jarvis");
    const done = [...p.actions.map((a) => a.op === "key" ? "press" : a.op), ...jarvisCalls.map(() => "jarvis")];
    assert.equal(done.length, fromModel.length, `${task}: ${JSON.stringify(done)} vs ${JSON.stringify(fromModel.map((c) => c.op))}`);
  }
});

test("'show my activity' reaches the model, which chooses Jarvis's activity command", async () => {
  const m = new Counting(new Demo());
  const said: string[] = [];
  const r = await runTask({ task: "show my activity", mode: "drive", model: m, platform: fake(), policy: policy(), store: store(), ask: async () => true, jarvis: async (w) => { said.push(w); return "Opened your Jarvis activity dashboard."; } });
  assert.equal(r.status, "finished");
  assert.deepEqual(said, ["activity"]);
  assert.ok(m.lines.includes("jarvis activity"));
});

function post(port: number, path: string, token: string, body: unknown): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = request({ host: "127.0.0.1", port, path, method: "POST", headers: { host: `127.0.0.1:${port}`, "x-jarvis-token": token, "content-type": "application/json" } }, (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => resolve(b)); });
    r.on("error", reject); r.end(JSON.stringify(body));
  });
}

test("the menu bar app's agent: every request, typed or heard, goes to the model; nothing acts without a model step", async () => {
  const home = tmp();
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "config.json"), JSON.stringify({ provider: "demo", onboarded: true, trayMode: "drive", watchActivity: false, dashboardPort: 0, speech: { provider: "none", model: "x" } }));
  const child = spawn(process.execPath, ["src/main.ts", "agent"], { env: { ...process.env, JARVIS_HOME: home, JARVIS_PLATFORM: "fake", JARVIS_MANAGED_POLICY: join(home, "none.json") }, stdio: ["pipe", "pipe", "pipe"] });
  const out: Record<string, unknown>[] = [];
  let buf = "";
  child.stdout.on("data", (b: Buffer) => { buf += b; let i; while ((i = buf.indexOf("\n")) >= 0) { try { out.push(JSON.parse(buf.slice(0, i))); } catch { /* not ours */ } buf = buf.slice(i + 1); } });
  const until = async (f: () => boolean, ms = 8000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error("timed out"); await new Promise((r) => setTimeout(r, 50)); } };
  try {
    await until(() => existsSync(join(home, "agent.json")));
    const a = JSON.parse(readFileSync(join(home, "agent.json"), "utf8"));
    const port = Number(new URL(a.url).port);
    const launch = async (talk: boolean) => JSON.parse(await post(port, "/api/ask", a.token, { launch: true, talk, text: "" }));
    assert.equal((await launch(false)).ok, true);
    await until(() => out.some(m => m.t === "panel"));
    assert.equal(out.some(m => m.t === "session-set"), false);
    assert.equal((await launch(true)).ok, true);
    await until(() => out.some(m => m.t === "session-set" && m.on === true && m.mic === true));
    const tasksEnded = () => (existsSync(join(home, "turns", `${dayOf(new Date())}.jsonl`)) ? readFileSync(join(home, "turns", `${dayOf(new Date())}.jsonl`), "utf8").split("\n").filter((l) => l.includes('"task.end"')).length : 0);
    child.stdin.write(JSON.stringify({ c: "ask", text: "let's go", heard: true }) + "\n");
    // The model asks; the person answers in the panel; the same task goes on.
    // Answer as soon as the question is up.
    let answered = false;
    await until(() => { if (!answered) void post(port, "/api/answer", a.token, { text: "open Finder" }).then((b) => { if (JSON.parse(b).ok) answered = true; }); return answered; });
    await until(() => tasksEnded() >= 1);
    child.stdin.write(JSON.stringify({ c: "ask", text: "show my activity" }) + "\n");
    await until(() => tasksEnded() >= 2);
    const started = JSON.parse(await post(port, "/api/ask", a.token, { launch: true, talk: true, text: "open Finder" }));
    assert.equal(started.ok, true);
    await until(() => tasksEnded() >= 3);
    const turns = readFileSync(join(home, "turns", `${dayOf(new Date())}.jsonl`), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    const tasks = turns.filter((t) => t.kind === "task");
    assert.equal(tasks.length, 3);
    for (const t of tasks) {
      const plans = turns.filter((x) => x.kind === "plan" && x.detail.task === t.detail.task);
      assert.ok(plans.length >= 1, `"${t.detail.text}" went to the model`);
      // Every action taken is one the model planned.
      const planned = plans.map((x) => x.summary).join("; ");
      for (const act of turns.filter((x) => x.kind === "action" && x.detail.task === t.detail.task)) assert.ok(planned.includes(act.detail.command), `${act.detail.command} was in the model's plan`);
    }
    assert.ok(out.some((m) => m.t === "open" && m.window === false), "the dashboard was opened by the model's jarvis activity command");
  } finally {
    child.stdin.end();
    child.kill();
  }
});

test("no local grammar acts without the model in the menu bar agent", () => {
  const src = readFileSync(new URL("../src/tray-agent.ts", import.meta.url), "utf8");
  assert.ok(!/ownCommand|isVague/.test(src));
  // Local controls can only repeat feedback, decline or stop work.
  const local = [...src.matchAll(/\/\^\(([^/]+)\)/g)].map((m) => m[1]);
  assert.deepEqual(local, []);
  const controls = readFileSync(new URL("../src/voice/controls.ts", import.meta.url), "utf8");
  assert.doesNotMatch(controls, /import |\bact\(|runTask\(|platform\./);
});
