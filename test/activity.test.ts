import { test } from "node:test";
import assert from "node:assert/strict";
import { ActivityWatcher } from "../src/activity/watcher.ts";
import { dayReport, focusSessions, merge, summary, duration } from "../src/activity/report.ts";
import { toCsv, toJson } from "../src/activity/export.ts";
import { dayOf, type Span } from "../src/activity/store.ts";
import { fake, policy, store } from "./helpers.ts";

const at = (h: number, m: number, s = 0) => new Date(2026, 11, 19, h, m, s).toISOString();
const span = (h1: number, m1: number, h2: number, m2: number, app: string, extra: Partial<Span> = {}): Span => ({ start: at(h1, m1), end: at(h2, m2), app, idle: false, ...extra });

test("the watcher merges samples into spans and records idle from when input stopped", async () => {
  const p = fake(), s = store();
  let now = new Date(2026, 11, 19, 9, 0, 0).getTime();
  const pol = policy();
  pol.activity = { ...pol.activity, idleAfterSeconds: 30 };
  const w = new ActivityWatcher(p, s, pol, () => now);
  p.front = { app: "Mail", privateWindow: false, domain: null };
  for (let i = 0; i < 6; i++) { await w.sample(); now += 5000; }   // 30 s in Mail
  p.front = { app: "Google Chrome", privateWindow: false, domain: "example.com" };
  for (let i = 0; i < 16; i++) { await w.sample(); now += 5000; }  // 80 s in Chrome
  p.idle = 40;                                                      // no input for 40 s, past the 30 s threshold
  await w.sample(); now += 5000;
  p.idle = 2;
  await w.sample(); now += 5000;
  await w.sample();
  w.stop();
  const spans = s.spans("2026-12-19");
  assert.deepEqual(spans.map((x) => [x.app, x.idle, x.domain ?? null]), [["Mail", false, null], ["Google Chrome", false, "example.com"], ["Google Chrome", true, "example.com"], ["Google Chrome", false, "example.com"]]);
  // Idle began when the input stopped: 40 s before it was noticed.
  const idle = spans[2]!;
  assert.equal(Date.parse(idle.start), new Date(2026, 11, 19, 9, 0, 110).getTime() - 40_000);
  for (const x of spans) assert.deepEqual(Object.keys(x).filter((k) => !["start", "end", "app", "idle", "domain", "private"].includes(k)), [], "no other field is ever written");
});

test("a private window's site is never recorded", async () => {
  const p = fake(), s = store();
  let now = new Date(2026, 11, 19, 10, 0, 0).getTime();
  const w = new ActivityWatcher(p, s, policy(), () => now);
  p.front = { app: "Google Chrome", privateWindow: true, domain: "secret.example" };
  for (let i = 0; i < 4; i++) { await w.sample(); now += 5000; }
  w.stop();
  const sp = s.spans("2026-12-19");
  assert.equal(sp[0]!.private, true);
  assert.equal(sp[0]!.domain, undefined);
  assert.ok(!JSON.stringify(sp).includes("secret.example"));
});

test("excluded apps are recorded only as Other app; sites can be turned off", async () => {
  const p = fake(), s = store();
  let now = new Date(2026, 11, 19, 11, 0, 0).getTime();
  const pol = policy();
  pol.activity = { ...pol.activity, excludeApps: ["Messages"], sites: false };
  const w = new ActivityWatcher(p, s, pol, () => now);
  p.front = { app: "Messages", privateWindow: false, domain: null };
  for (let i = 0; i < 3; i++) { await w.sample(); now += 5000; }
  p.front = { app: "Safari", privateWindow: null, domain: "news.example" };
  for (let i = 0; i < 3; i++) { await w.sample(); now += 5000; }
  w.stop();
  const sp = s.spans("2026-12-19");
  assert.equal(sp[0]!.app, "Other app");
  assert.ok(!JSON.stringify(sp).includes("news.example"));
});

test("focus sessions: ten minutes or more in one app, short glances do not break them", () => {
  const spans = [span(9, 0, 9, 8, "Code"), span(9, 8, 9, 8, "Slack", { end: at(9, 8, 30) }), { ...span(9, 8, 9, 25, "Code"), start: at(9, 8, 30) }, span(9, 25, 9, 30, "Mail")];
  const f = focusSessions(spans);
  assert.equal(f.length, 1);
  assert.equal(f[0]!.app, "Code");
  assert.ok(f[0]!.seconds >= 24 * 60);
});

test("the day report: active, idle, by app and site, switches, agent time", () => {
  const spans = [span(9, 0, 9, 30, "Code"), span(9, 30, 9, 40, "Safari", { domain: "docs.example" }), { ...span(9, 40, 9, 50, "Safari"), idle: true }, span(9, 50, 10, 10, "Code")];
  const turns = [
    { seq: 1, at: at(9, 41), kind: "task", summary: "open TextEdit", detail: { task: "t1", text: "open TextEdit", mode: "drive", provider: "demo" }, actor: "person" as const },
    { seq: 2, at: at(9, 41, 5), kind: "action", summary: "open TextEdit: done", detail: { task: "t1", outcome: "done" }, actor: "agent" as const },
    { seq: 3, at: at(9, 41, 20), kind: "task.end", summary: "Finished", detail: { task: "t1", status: "finished" }, actor: "agent" as const },
  ];
  const r = dayReport("2026-12-19", spans, turns);
  assert.equal(r.activeSeconds, 60 * 60);
  assert.equal(r.idleSeconds, 10 * 60);
  assert.deepEqual(r.byApp.map((a) => a.app), ["Code", "Safari"]);
  assert.deepEqual(r.bySite, [{ domain: "docs.example", seconds: 600 }]);
  assert.equal(r.switches, 2);
  assert.equal(r.agent.seconds, 20);
  assert.equal(r.agent.tasks[0]!.personTurns, 1);
  assert.equal(r.agent.tasks[0]!.agentTurns, 2);
  assert.equal(r.agent.tasks[0]!.actions, 1);
  const words = summary(r).join(" ");
  assert.match(words, /active for 1 h and idle for 10 min/);
  assert.match(words, /Jarvis worked for you for 20 s across 1 task/);
  assert.ok(!/—/.test(words), "no em dashes");
});

test("merge joins the minute-by-minute pieces", () => {
  const m = merge([span(9, 0, 9, 1, "A"), span(9, 1, 9, 2, "A"), span(9, 2, 9, 3, "B")]);
  assert.equal(m.length, 2);
});

test("export: CSV with formula-like cells kept as text, JSON with reports", () => {
  const s = store();
  s.appendSpan(span(9, 0, 9, 10, "=HYPERLINK(\"x\")"));
  const csv = toCsv(s, "2026-12-19", "2026-12-19");
  assert.match(csv, /^date,start,end,seconds,app,site,idle,private_window/);
  assert.match(csv, /"'=HYPERLINK\(""x""\)"/);
  const j = JSON.parse(toJson(s, "2026-12-19", "2026-12-19"));
  assert.equal(j.days[0].report.activeSeconds, 600);
});

test("durations and dates in plain words", () => {
  assert.equal(duration(45), "45 s");
  assert.equal(duration(3600 + 120), "1 h 2 min");
  assert.equal(dayOf(new Date(2026, 0, 5, 23, 59)), "2026-01-05");
});

test("dry runs are listed but not counted as time Jarvis worked", () => {
  const turns = [
    { seq: 1, at: at(9, 0), kind: "task", summary: "x", detail: { task: "d", text: "x", mode: "dry", provider: "demo" }, actor: "person" as const },
    { seq: 2, at: at(9, 0, 30), kind: "task.end", summary: "Planned", detail: { task: "d", status: "planned" }, actor: "agent" as const },
  ];
  const r = dayReport("2026-12-19", [], turns);
  assert.equal(r.agent.seconds, 0);
  assert.equal(r.agent.tasks.length, 1);
  assert.match(summary(r).join(" "), /planned 1 task as a dry run/);
});
