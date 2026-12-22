import { test } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { runTask } from "../src/agent/loop.ts";
import { act, sameApp } from "../src/agent/act.ts";
import { VAGUE_QUESTION } from "../src/agent/vague.ts";
import { Demo } from "../src/models/demo.ts";
import { bump, emptyPanel, stepState } from "../src/panel.ts";
import { startDashboard } from "../src/dashboard/server.ts";
import { MemorySecrets } from "../src/secrets.ts";
import { panelPage } from "../src/ui/panel.ts";
import { fake, policy, store, tmp } from "./helpers.ts";

test("open Finder in Drive: opened through the platform, and done only once Finder is in front", async () => {
  const p = fake();
  p.front = { app: "Terminal", privateWindow: false, domain: null };
  const r = await runTask({ task: "open Finder", mode: "drive", model: new Demo(), platform: p, policy: policy(), store: store(), ask: async () => true, sleep: async () => {} });
  assert.equal(r.status, "finished");
  assert.deepEqual(p.actions.map((a) => [a.op, a.args[0]]), [["open", "Finder"]]);
  assert.equal(p.front?.app, "Finder");
});

test("an app that never comes to the front is a failure, said plainly", async () => {
  const p = fake();
  p.front = { app: "Terminal", privateWindow: false, domain: null };
  p.openApp = async (name: string) => { p.actions.push({ op: "open", args: [name] }); };
  const r = await act({ op: "open", app: "Finder" }, { platform: p, policy: policy(), store: store(), mode: "drive", ask: async () => true, obs: null, task: "t", step: 1, index: 0, executed: new Set(), sleep: async () => {} });
  assert.equal(r.outcome, "failed");
  assert.match(r.text, /Finder did not come to the front \(Terminal is in front\)/);
});

test("app names match the way people say them", () => {
  assert.ok(sameApp("finder", "Finder"));
  assert.ok(sameApp("Finder.app", "Finder"));
  assert.ok(sameApp("Word", "Microsoft Word"));
  assert.ok(!sameApp("Notes", "Stickies"));
});

test("panel steps read as plain states; Dry run steps are never shown as done", () => {
  assert.equal(stepState("dry", "allow", "planned"), "planned");
  assert.equal(stepState("dry", "ask", "planned"), "would-ask");
  assert.equal(stepState("drive", "allow", "done"), "done");
  assert.equal(stepState("drive", "allow", "failed"), "failed");
  assert.equal(stepState("drive", "deny", "refused"), "refused");
  const p = emptyPanel("dry", "macos");
  bump(p, { status: "listening", partial: "open fin" });
  assert.equal(p.seq, 1);
});

function call(port: number, path: string, token: string | null, method = "GET", body?: unknown): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const r = request({ host: "127.0.0.1", port, path, method, headers: { host: `127.0.0.1:${port}`, ...(token ? { "x-jarvis-token": token } : {}), "content-type": "application/json" } }, (res) => {
      let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => resolve({ status: res.statusCode!, body: b }));
    });
    r.on("error", reject);
    if (body !== undefined) r.write(JSON.stringify(body));
    r.end();
  });
}

test("the panel: state, an answer that continues the task, Drive and do it, restart", async () => {
  const state = { ...emptyPanel("dry", "macos"), question: VAGUE_QUESTION, status: "question" as const, seq: 3 };
  const answers: string[] = [];
  let redo = 0, restarts = 0;
  const d = await startDashboard({ store: store(), platform: fake(), secrets: new MemorySecrets(), port: 0, env: { JARVIS_HOME: tmp() },
    panel: { get: () => state, answer: (t) => { answers.push(t); return true; }, driveAndRedo: async () => { redo++; return { ok: true }; }, close: () => {} },
    onRestart: () => { restarts++; } });
  try {
    assert.equal((await call(d.port, "/api/panel", null)).status, 403);
    assert.equal(JSON.parse((await call(d.port, "/api/panel", d.token)).body).question, VAGUE_QUESTION);
    assert.equal((await call(d.port, `/panel?t=${d.token}`, null)).status, 200);
    await call(d.port, "/api/answer", d.token, "POST", { text: "open Finder" });
    assert.deepEqual(answers, ["open Finder"]);
    await call(d.port, "/api/redo-drive", d.token, "POST", {});
    await call(d.port, "/api/restart", d.token, "POST", {});
    assert.deepEqual([redo, restarts], [1, 1]);
  } finally { d.server.close(); }
});

test("the panel page: the mode as a large chip, the switch, the Dry run notice, a reply box", () => {
  const h = panelPage("t", { inlineFonts: false });
  for (const s of ['id="modeChip"', "Switch to Drive", "Planned only. Switch to Drive to do it.", 'id="qInput"', "⌃ ⌥ Space for voice", "Choose model", "Say “confirm”"]) assert.ok(h.includes(s), s);
  assert.ok(!h.includes("—"));
});

test("the scripts in setup and the panel parse (a page whose script breaks shows nothing)", async () => {
  const { onboardingPage } = await import("../src/ui/onboarding.ts");
  const { defaultConfig } = await import("../src/config.ts");
  const perms = { accessibility: false, screen: false, automation: null, microphone: null };
  for (const step of [1, 2, 3, 4]) {
    for (const html of [onboardingPage(defaultConfig(), perms, "t", { step, iconVisible: false }), panelPage("t")]) {
      const js = html.slice(html.lastIndexOf("<script>") + 8, html.lastIndexOf("</script>"));
      assert.doesNotThrow(() => new Function(js), `step ${step}`);
    }
  }
});

test("a loose app match says what was opened, and offers Jarvis's activity", async () => {
  const { looseOpen } = await import("../src/agent/own.ts");
  assert.deepEqual(looseOpen("open activity app", "Activity Monitor"), { note: "Opened Activity Monitor.", offerActivity: true });
  assert.equal(looseOpen("open Activity Monitor", "Activity Monitor"), null);
});

test("inline handlers never name a function that is also an element id or name (the form's scope would win)", async () => {
  const { onboardingPage } = await import("../src/ui/onboarding.ts");
  const { defaultConfig } = await import("../src/config.ts");
  const pages = [panelPage("t"), onboardingPage(defaultConfig(), { accessibility: false, screen: false, automation: null, microphone: null }, "t", { step: 4 })];
  for (const html of pages) {
    const ids = new Set([...html.matchAll(/\b(?:id|name)="([^"]+)"/g)].map((m) => m[1]));
    for (const m of html.matchAll(/on(?:submit|click|change)="(?:return )?([A-Za-z_$][\w$]*)\(/g)) assert.ok(!ids.has(m[1]!), `handler ${m[1]} collides with an element`);
    for (const m of html.matchAll(/<form\b[^>]*>/g)) assert.match(m[0], /action="javascript:void 0"|onsubmit="return /, "a form never submits by itself");
  }
});
