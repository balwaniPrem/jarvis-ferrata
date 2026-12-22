import { test } from "node:test";
import assert from "node:assert/strict";
import { runTask, compact } from "../src/agent/loop.ts";
import { dayOf } from "../src/activity/store.ts";
import { Demo } from "../src/models/demo.ts";
import type { ChatRequest, Model } from "../src/models/types.ts";
import { fake, policy, store } from "./helpers.ts";

/** A model that answers from a script, one answer a turn, and keeps every request it was sent. */
class Scripted implements Model {
  readonly provider = "demo" as const;
  readonly model = "scripted";
  readonly host = null;
  requests: ChatRequest[] = [];
  private readonly answers: string[];
  constructor(answers: string[]) { this.answers = answers; }
  async complete(req: ChatRequest) { this.requests.push(req); return this.answers.shift() ?? 'done "out of script"'; }
}
const yes = async () => true;
const no = async () => false;

test("dry run: plans on the screen, checks every command, runs nothing", async () => {
  const p = fake(), s = store();
  const r = await runTask({ task: "open TextEdit, then type hello, then click Send", mode: "dry", model: new Demo(), platform: p, policy: policy(), store: s, ask: yes });
  assert.equal(r.status, "planned");
  assert.equal(p.actions.length, 0);
  const decided = s.actions(dayOf(new Date())).filter((a) => a.phase === "decided");
  assert.deepEqual(decided.map((a) => a.decision), ["allow", "allow", "ask"], "the Send click would ask");
});

test("drive with the demo model: each step runs, with a fresh look after each", async () => {
  const p = fake(), s = store();
  const r = await runTask({ task: "open TextEdit, then type hello, then click Bold", mode: "drive", model: new Demo(), platform: p, policy: policy(), store: s, ask: yes });
  assert.equal(r.status, "finished");
  assert.deepEqual(p.actions.map((a) => a.op), ["open", "type", "click"]);
  assert.equal(p.captures.length, 4, "one look per step, and one before done");
  // Element #2 (Bold) is at 200,100 80x30... its center in points.
  assert.deepEqual(p.actions[2]!.args.slice(0, 2), [220, 115]);
});

test("pixels in the picture become screen points", async () => {
  const p = fake(); // the picture is half the screen's width
  await runTask({ task: "x", mode: "drive", model: new Scripted(["click 110 60", 'done "ok"']), platform: p, policy: policy(), store: store(), ask: yes });
  assert.deepEqual(p.actions[0]!.args.slice(0, 2), [220, 120]);
});

test("a consequential click asks the person; no means nothing happens and the task ends", async () => {
  const p = fake();
  const r = await runTask({ task: "send it", mode: "drive", model: new Scripted(["click #1"]), platform: p, policy: policy(), store: store(), ask: no });
  assert.equal(r.status, "declined");
  assert.equal(p.actions.length, 0);
});

test("a consequential click runs only after a yes", async () => {
  const p = fake();
  let asked = 0;
  const r = await runTask({ task: "send it", mode: "drive", model: new Scripted(["click #1", 'done "sent"']), platform: p, policy: policy(), store: store(), ask: async () => { asked++; return true; } });
  assert.equal(r.status, "finished");
  assert.equal(asked, 1);
  assert.equal(p.actions[0]!.op, "click");
});

test("Esc twice stops the task before the next action", async () => {
  const p = fake();
  p.afterAction = (_a, pp) => pp.emit({ t: "stop" });
  const r = await runTask({ task: "x", mode: "drive", model: new Scripted(["open \"TextEdit\"", "type \"a\"", "type \"b\""]), platform: p, policy: policy(), store: store(), ask: yes });
  assert.equal(r.status, "stopped");
  assert.deepEqual(p.actions.map((a) => a.op), ["open"]);
});

test("moving the mouse while Jarvis types pauses it; the person chooses to stop", async () => {
  const p = fake();
  p.afterAction = (a, pp) => { if (a.op === "type") pp.emit({ t: "input", kind: "mouse" }); };
  const asks: string[] = [];
  const r = await runTask({ task: "x", mode: "drive", model: new Scripted(['type "a"', 'type "b"']), platform: p, policy: policy(), store: store(), ask: async (q) => { asks.push(q.title); return false; } });
  assert.equal(r.status, "stopped");
  assert.deepEqual(asks, ["Paused because you moved the mouse."]);
  assert.equal(p.actions.length, 1);
});

test("moving the mouse while Jarvis plans or opens an app never pauses it", async () => {
  const p = fake();
  p.afterAction = (_a, pp) => pp.emit({ t: "input", kind: "mouse" });
  const m = new Scripted(['open "Activity Monitor"', 'done "Opened Activity Monitor."']);
  const real = m.complete.bind(m);
  m.complete = async (req) => { p.emit({ t: "input", kind: "mouse" }); return real(req); };
  const asks: string[] = [];
  const r = await runTask({ task: "open Activity Monitor", mode: "drive", model: m, platform: p, policy: policy(), store: store(), ask: async (q) => { asks.push(q.title); return true; }, sleep: async () => {} });
  assert.equal(r.status, "finished");
  assert.deepEqual(asks, []);
});

test("a finished task ends as done even if the mouse moved right after the last step", async () => {
  const p = fake();
  p.afterAction = (_a, pp) => pp.emit({ t: "input", kind: "mouse" });
  const r = await runTask({ task: "x", mode: "drive", model: new Scripted(['type "a"\ndone "ok"']), platform: p, policy: policy(), store: store(), ask: async () => false });
  assert.equal(r.status, "finished");
});

test("drive does not start when the keyboard and mouse cannot be watched", async () => {
  const p = fake();
  p.canWatch = false;
  const r = await runTask({ task: "x", mode: "drive", model: new Scripted(['open "TextEdit"']), platform: p, policy: policy(), store: store(), ask: yes });
  assert.equal(r.status, "refused");
  assert.equal(p.actions.length, 0);
});

test("guide mode points and never acts", async () => {
  const p = fake();
  const r = await runTask({ task: "click Send", mode: "guide", model: new Demo(), platform: p, policy: policy(), store: store(), ask: yes });
  assert.deepEqual(p.actions.map((a) => a.op), ["point"]);
  assert.notEqual(r.status, "failed");
  const m = new Scripted(['click #2', 'done "x"']);
  const p2 = fake();
  await runTask({ task: "x", mode: "guide", model: m, platform: p2, policy: policy(), store: store(), ask: yes });
  assert.deepEqual(p2.actions, []);
});

test("no picture is sent while a password field has the keyboard, and its value is never read", async () => {
  const p = fake();
  p.focus = { role: "AXTextField/AXSecureTextField", label: "Password", secure: true, app: "TextEdit" };
  p.els[3] = { ...p.els[3]!, value: "should-never-appear" };
  const m = new Scripted(['done "x"']);
  await runTask({ task: "x", mode: "dry", model: m, platform: p, policy: policy(), store: store(), ask: yes });
  const req = JSON.stringify(m.requests[0]);
  assert.ok(!req.includes('"type":"image"'));
  assert.ok(!req.includes("should-never-appear"));
  assert.match(req, /password field has the keyboard/);
});

test("nothing from a hidden app or a private window in front is sent", async () => {
  for (const front of [{ app: "1Password", privateWindow: false }, { app: "Google Chrome", privateWindow: true }]) {
    const p = fake();
    p.front = front;
    const m = new Scripted(['done "x"']);
    await runTask({ task: "x", mode: "dry", model: m, platform: p, policy: policy(), store: store(), ask: yes });
    const req = JSON.stringify(m.requests[0]);
    assert.ok(!req.includes('"type":"image"'), front.app);
    assert.ok(!req.includes("Bold"), "no elements either");
    assert.equal(p.captures.length, 0);
  }
});

test("hidden apps and apps with a private window are left out of every picture", async () => {
  const p = fake();
  p.privates = ["Google Chrome"];
  await runTask({ task: "x", mode: "dry", model: new Scripted(['done "x"']), platform: p, policy: policy(), store: store(), ask: yes });
  assert.ok(p.captures[0]!.hiddenApps.includes("1Password"));
  assert.ok(p.captures[0]!.hiddenApps.includes("Google Chrome"));
});

test("only the newest picture is sent again", () => {
  const img = { type: "image" as const, mime: "image/jpeg", data: "x" };
  const h = compact([{ role: "user", parts: [img] }, { role: "assistant", parts: [{ type: "text", text: "a" }] }, { role: "user", parts: [img] }]);
  assert.equal(h[0]!.parts[0]!.type, "text");
  assert.equal(h[2]!.parts[0]!.type, "image");
});

test("turns are recorded in Parallax's shape, person and agent", async () => {
  const s = store();
  await runTask({ task: "open TextEdit", mode: "drive", model: new Demo(), platform: fake(), policy: policy(), store: s, ask: yes });
  const turns = s.turns(dayOf(new Date()));
  for (const t of turns) assert.deepEqual(Object.keys(t).sort(), ["actor", "at", "detail", "kind", "seq", "summary"]);
  assert.equal(turns[0]!.actor, "person");
  assert.ok(turns.some((t) => t.actor === "agent" && t.kind === "action"));
  assert.ok(turns.every((t, i) => i === 0 || t.seq > turns[i - 1]!.seq));
});

test("an action already executed under its key is not executed twice", async () => {
  const { act } = await import("../src/agent/act.ts");
  const p = fake(), s = store();
  const ctx = { platform: p, policy: policy(), store: s, mode: "drive" as const, ask: yes, obs: null, task: "t", step: 1, index: 0, executed: new Set<string>() };
  await act({ op: "press", combo: "cmd+b" }, ctx);
  const again = await act({ op: "press", combo: "cmd+b" }, ctx);
  assert.equal(again.outcome, "skipped");
  assert.equal(p.actions.length, 1);
  const phases = s.actions(dayOf(new Date())).map((a) => a.phase);
  assert.deepEqual(phases.slice(0, 3), ["decided", "executed", "settled"]);
});

test("the model's question goes to the person, and the answer back to the model", async () => {
  const m = new Scripted(['ask "Which file?"', 'done "ok"']);
  const r = await runTask({ task: "x", mode: "drive", model: m, platform: fake(), policy: policy(), store: store(), ask: yes, answer: async () => "notes.txt" });
  assert.equal(r.status, "finished");
  assert.match(JSON.stringify(m.requests[1]), /notes.txt/);
});

test("lines that are not commands are ignored and the model is told", async () => {
  const m = new Scripted(["Sure, I'll do that.\nrm -rf ~", 'done "ok"']);
  const p = fake();
  await runTask({ task: "x", mode: "drive", model: m, platform: p, policy: policy(), store: store(), ask: yes });
  assert.equal(p.actions.length, 0);
  assert.match(JSON.stringify(m.requests[1]), /were not commands and were ignored/);
});

test("a connected model must inspect the result before finishing, without replaying the action", async () => {
  const script = new Scripted(['type "January"\ndone "premature"', 'done "checked"']);
  const model: Model = { provider: "compatible", host: "localhost", model: "fixture", complete: req => script.complete(req) };
  let looks = 0;
  const platform = fake();
  platform.afterAction = (action, p) => {
    if (action.op === "type") p.els[2]!.label = "Month updated";
  };
  const r = await runTask({ task: "enter month", context: "Quarterly report", mode: "drive", model, platform, policy: policy(), store: store(), ask: yes, report: e => { if (e.t === "look") looks++; } });
  assert.equal(looks, 2);
  assert.equal(script.requests.length, 2);
  assert.equal(platform.actions.filter(a => a.op === "type").length, 1);
  assert.doesNotMatch(JSON.stringify(script.requests[0]), /Month updated/);
  assert.match(JSON.stringify(script.requests[1]!.messages.at(-1)), /Month updated/);
  assert.match(JSON.stringify(script.requests[1]), /Quarterly report/);
  assert.equal(r.summary, "checked");
});

test("a spoken correction invalidates a pending plan before it can click", async () => {
  const platform = fake();
  const updates: string[] = [];
  const script = new Scripted(["click #1", "click #2", 'done "corrected"']);
  const model: Model = { provider: "compatible", model: "fixture", host: "localhost", complete: async req => {
    if (!script.requests.length) updates.push("Actually use the second option");
    return script.complete(req);
  }};
  const result = await runTask({ task: "choose first", model, mode: "drive", platform, policy: policy(), store: store(), ask: yes, takeGuidance: () => updates.splice(0) });
  assert.equal(result.status, "finished");
  assert.match(JSON.stringify(script.requests[1]), /Actually use the second option/);
  assert.deepEqual(platform.actions.map(a => a.args[0]), [220]);
});

test("a hidden screen never resends a previous picture", async () => {
  const platform = fake();
  platform.afterAction = () => { platform.front = { app: "1Password", privateWindow: false }; };
  const model = new Scripted(['type "test"', 'done "ok"']);
  await runTask({ task: "x", mode: "drive", model, platform, policy: policy(), store: store(), ask: yes });
  assert.match(JSON.stringify(model.requests[0]), /"type":"image"/);
  assert.doesNotMatch(JSON.stringify(model.requests[1]), /"type":"image"/);
});

test("stop while waiting for the model discards its action", async () => {
  const platform = fake(), stopSignal = { stopped: false };
  const model: Model = { provider: "compatible", model: "fixture", host: "localhost", complete: async () => {
    stopSignal.stopped = true;
    return "click #2";
  }};
  const result = await runTask({ task: "choose second", model, mode: "drive", platform, policy: policy(), store: store(), ask: yes, stopSignal });
  assert.equal(result.status, "stopped");
  assert.deepEqual(platform.actions, []);
});

test("approving Safari navigation by mouse does not pause the next step", async () => {
  const p = fake();
  p.front = { app: "Safari", privateWindow: null, pid: 11 };
  p.focus = null;
  const model = new Scripted(['type "google.com" in "Safari"', 'done "entered"']);
  const asks: string[] = [];
  const r = await runTask({ task: "go to google.com", mode: "drive", model, platform:p, policy:policy(), store:store(), ask:async q=>{
    asks.push(q.kind ?? "");
    assert.equal(q.voiceEligible, true);
    p.emit({t:"input",kind:"mouse"});
    return true;
  }});
  assert.equal(r.status,"finished");
  assert.deepEqual(asks, ["confirm"]);
  assert.deepEqual(p.actions.map(a => a.op), ["type"]);
});

test("a browser switch while confirming prevents typing", async () => {
  const p = fake();
  p.front = { app: "Safari", privateWindow: false, pid: 11 };
  p.focus = null;
  await runTask({ task:"navigate", mode:"drive", model:new Scripted(['type "google.com"']),platform:p,policy:policy(),store:store(),ask:async()=>{
    p.front = {app:"Notes",privateWindow:false,pid:33};
    return true;
  }});
  assert.equal(p.actions.length,0);
});

test("Safari and Chrome navigate once without typing, asking, or replaying a trailing Enter", async () => {
  for (const app of ["Safari", "Google Chrome"]) {
    const p = fake();
    p.focus = null;
    p.front = { app, pid: 42, privateWindow: null };
    const opened: string[] = [];
    const platform = Object.assign(p, {openHomepage: async (browser:string, host:string) => {
      assert.equal(browser, app);
      opened.push(host);
      p.front!.domain = host;
    }});
    const model = new Scripted(['type "https://google.com" in "' + app + '"\npress enter']);
    const result = await runTask({task:"Go to website google.com",model,platform,policy:policy(),store:store(),mode:"drive", ask:async()=>assert.fail("unexpected approval")});
    assert.equal(result.status,"finished");
    assert.deepEqual(opened,["google.com"]);
    assert.deepEqual(p.actions,[]);
  }
});

test("website routing requires a matching model destination and honors app policy", async () => {
  for (const restricted of [true,false]) {
    const p = fake();
    p.front = {app:"Safari", privateWindow:false};
    const platform = Object.assign(p,{openHomepage:async()=>assert.fail("unexpected navigation")});
    const result = await runTask({task:"open google.com",model:new Scripted([restricted?'open "https://google.com/"':'open "https://other.example/"']),platform,policy:policy(restricted?{allowedApps:["Notes"]}:{}),store:store(),mode:"drive",ask:no});
    assert.ok(["failed","refused"].includes(result.status));
    assert.deepEqual(p.actions,[]);
  }
});

test("pointer settling after approval is ignored but a deliberate click still pauses", async () => {
  for (const kind of ["move","mouse","key"] as const) {
    const p=fake(); p.focus=null;
    p.afterAction=()=>p.emit({t:"input",kind});
    const prompts:string[]=[];
    await runTask({task:"type google",model:new Scripted(['type "google"', 'done "entered"']),platform:p,policy:policy(),store:store(),mode:"drive",ask:async q=>{prompts.push(q.kind!);return true;}});
    assert.deepEqual(prompts,kind==="move"?["confirm"]:["confirm","pause"]);
  }
});
