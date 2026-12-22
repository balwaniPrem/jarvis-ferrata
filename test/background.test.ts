/**
 * 0.4: Jarvis works through the applications while the person keeps their mouse, keyboard and front window. Everything
 * here runs on a pretend computer; nothing touches a real screen, application or keyboard.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { act, type ActContext } from "../src/agent/act.ts";
import { parse, parseLine, type Command } from "../src/agent/commands.ts";
import { inBackground, runTask, type LoopEvent } from "../src/agent/loop.ts";
import { askedToSee } from "../src/agent/navigation.ts";
import { observe } from "../src/agent/observe.ts";
import { systemPrompt } from "../src/agent/prompt.ts";
import { APP_ACTIONS, addressCarriesData, checkAction, homePath, wrap } from "../src/apps/catalog.ts";
import { dayOf } from "../src/activity/store.ts";
import type { ChatRequest, Model } from "../src/models/types.ts";
import { BackgroundFakePlatform } from "../src/platform/fake.ts";
import { MacOS, scriptProblem } from "../src/platform/macos.ts";
import type { ConfirmRequest } from "../src/platform/types.ts";
import { fakeSys, policy, store } from "./helpers.ts";

const ROOT = join(import.meta.dirname, "..");

/** A connected model (not the demo), so the loop looks again after every action, as in real use. */
class Scripted implements Model {
  readonly provider = "compatible" as const; readonly model = "scripted"; readonly host = "localhost";
  requests: ChatRequest[] = [];
  private readonly answers: string[];
  constructor(answers: string[]) { this.answers = answers; }
  async complete(req: ChatRequest) { this.requests.push(req); const a = this.answers.shift() ?? 'done "out of script"'; for (const p of a.match(/.{1,7}/gs) ?? []) req.onText?.(p); return a; }
}
const lastText = (m: Scripted, i: number) => m.requests[i]!.messages.at(-1)!.parts.map((p) => (p.type === "text" ? p.text : "")).join("\n");

async function run(answers: string[], o: { task?: string; p?: BackgroundFakePlatform; ask?: ActContext["ask"]; report?: (e: LoopEvent) => void; mode?: "drive" | "dry"; policy?: Parameters<typeof policy>[0] } = {}) {
  const p = o.p ?? new BackgroundFakePlatform();
  p.front ??= { app: "TextEdit", privateWindow: false, domain: null };
  const m = new Scripted(answers), s = store();
  const asked: ConfirmRequest[] = [];
  const r = await runTask({ task: o.task ?? "do it", mode: o.mode ?? "drive", model: m, platform: p, policy: policy(o.policy), store: s, sleep: async () => {}, report: o.report, ask: async (q) => { asked.push(q); return o.ask ? o.ask(q) : true; } });
  return { p, m, s, r, asked, ops: p.actions.map((a) => a.op) };
}
const HANDS = ["click", "type", "key", "scroll"];

test("the background commands parse, and a broken one is said rather than guessed", () => {
  assert.deepEqual(parseLine('look "Mail"'), { op: "look", app: "Mail" });
  assert.deepEqual(parseLine("tap #4"), { op: "tap", id: 4 });
  assert.deepEqual(parseLine('fill #2 "Friday"'), { op: "fill", id: 2, text: "Friday", how: "replace" });
  assert.deepEqual(parseLine('append #2 " and Monday"'), { op: "fill", id: 2, text: " and Monday", how: "append" });
  assert.deepEqual(parseLine('menu "File > New Note" in "Notes"'), { op: "menu", path: ["File", "New Note"], app: "Notes" });
  assert.deepEqual(parseLine('app mail.draft {"subject":"a \\"b\\"","body":"x > y"}'), { op: "app", action: "mail.draft", args: { subject: 'a "b"', body: "x > y" } });
  assert.deepEqual(parseLine('mcp notes search {"q":"x"}'), { op: "mcp", server: "notes", tool: "search", args: { q: "x" } });
  assert.deepEqual(parseLine('shortcut "Morning" "now"'), { op: "shortcut", name: "Morning", input: "now" });
  for (const bad of ["tap 10 20", "fill #2", 'menu "File"', "app mail.draft {oops", "app nonsense", "mcp x"]) assert.ok("why" in parseLine(bad), bad);
});

test("a background task never uses the mouse or keyboard, never comes to the front, and the person moving the mouse pauses nothing", async () => {
  const p = new BackgroundFakePlatform();
  p.front = { app: "Safari", privateWindow: false, domain: null };
  p.wins.Safari = { els: [] };
  // Hands on the mouse and keyboard the whole time.
  p.afterAction = (_a, pp) => { pp.emit({ t: "input", kind: "mouse" }); pp.emit({ t: "input", kind: "key" }); };
  const { r, asked, ops } = await run(['look "Mail"', 'note "Filling in the subject"\nfill #2 "Friday"', "tap #5", 'done "Filled in the subject."'], { p });
  assert.equal(r.status, "finished");
  assert.deepEqual(ops, ["ax-set", "ax-press"]);
  assert.deepEqual(asked, []);
  assert.deepEqual(p.raised, []);
  assert.equal(p.front?.app, "Safari", "the person's application stayed in front");
});

test("the model is asked at every step, with the working window's own picture and elements even when it is behind", async () => {
  const p = new BackgroundFakePlatform();
  p.front = { app: "TextEdit", privateWindow: false, domain: null };
  const { m } = await run(['look "Mail"', "tap #5", 'done "ok"'], { p });
  assert.equal(m.requests.length, 3);
  assert.match(lastText(m, 0), /Working window: TextEdit \(in front\)/);
  assert.match(lastText(m, 1), /Working window: Mail \(behind the person's own windows\)/);
  assert.match(lastText(m, 1), /#5 AXButton "Get Mail"/);
  for (const req of m.requests) assert.ok(req.messages.at(-1)!.parts.some((x) => x.type === "image"), "a picture every time");
  const img = m.requests[1]!.messages.at(-1)!.parts.find((x) => x.type === "image") as { data: string };
  assert.equal(Buffer.from(img.data, "base64").toString(), "window of Mail");
});

test("the task stays on the window it began with when the person switches applications", async () => {
  const p = new BackgroundFakePlatform();
  p.front = { app: "Mail", privateWindow: false, domain: null };
  p.afterAction = (_a, pp) => { pp.front = { app: "TextEdit", privateWindow: false, domain: null }; };
  const { m } = await run(["tap #5", 'done "ok"'], { p });
  assert.match(lastText(m, 1), /Working window: Mail \(behind/);
});

test("coordinates are the window's own: elements are placed inside its picture", async () => {
  const p = new BackgroundFakePlatform(); // window at 20,40; the picture is half its size
  const o = await observe(p, policy(), { app: "Mail" });
  assert.equal(o.scale, 0.5);
  assert.equal(o.target?.app, "Mail");
  const { m } = await run(['done "ok"'], { p });
  // Send is at 100,100 on the screen: 80,60 in the window, 40,30 in its picture.
  assert.match(lastText(m, 0), /#1 AXButton "Send" 40,30 40x15/);
});

/* ------------------------------------------------------------------ the gate, on every new way of acting */

test("a send is a send however it is done: a button press, a menu item, an Apple Event, a message", async () => {
  for (const line of ["tap #1", 'menu "Message > Send" in "Mail"', 'app mail.send {"to":"ana@example.com","subject":"Hi","body":"x"}', 'app messages.send {"to":"+15550100","text":"hi"}']) {
    const { r, asked, p } = await run(['look "Mail"', line], { ask: async () => false });
    assert.equal(asked.length, 1, line);
    assert.equal(asked[0]!.title, "Send this?", line);
    assert.equal(asked[0]!.voiceEligible, undefined, `${line}: a spoken yes cannot approve it`);
    assert.equal(r.status, "declined", line);
    assert.deepEqual(p.actions, [], `${line}: nothing happened`);
  }
});

test("the question shows exactly what would go out, and the log never does", async () => {
  const line = 'app mail.send {"to":"ana@example.com","subject":"Numbers","body":"The secret figure is 42."}';
  const { asked, s, p } = await run([line, 'done "sent"']);
  assert.match(asked[0]!.action, /Send an email to ana@example\.com: "Numbers"/);
  assert.match(asked[0]!.details!, /The secret figure is 42\./);
  assert.deepEqual(p.scripts[0]!.input, { to: "ana@example.com", subject: "Numbers", body: "The secret figure is 42." });
  const day = dayOf(new Date());
  const log = JSON.stringify([s.actions(day), s.turns(day)]);
  assert.ok(!log.includes("secret figure") && !log.includes("ana@example.com"), log);
});

test("deleting, quitting, closing and unsaved changes ask, by menu and by button", async () => {
  const p = new BackgroundFakePlatform();
  p.wins.Mail!.els.push({ id: 6, role: "AXButton/AXCloseButton", label: "", x: 0, y: 0, w: 10, h: 10 }, { id: 7, role: "AXButton", label: "Don\u2019t Save", x: 0, y: 0, w: 10, h: 10 });
  const cases: [string, RegExp][] = [
    ['menu "Edit > Delete" in "Mail"', /Delete something/], ['menu "Mail > Quit Mail" in "Mail"', /Quit an app/], ['menu "File > Close" in "Mail"', /Close this window/],
    ['menu "Apple > Log Out" in "Mail"', /Log out/], ["tap #6", /Close this window/], ["tap #7", /Delete something/],
    ['app calendar.delete {"id":"1","title":"x"}', /Delete something/], ['app files.trash {"path":"~/Desktop/a.txt"}', /Delete something/],
  ];
  for (const [line, title] of cases) {
    const { asked, r } = await run(['look "Mail"', line], { p, ask: async () => false });
    assert.equal(asked.length, 1, line);
    assert.match(asked[0]!.title, title, line);
    assert.equal(r.status, "declined");
  }
  assert.deepEqual(p.actions, []);
});

test("an unnamed control asks, and so does writing over text; adding to it, and ordinary controls, do not", async () => {
  assert.equal((await run(['look "Mail"', "tap #4", 'done "x"'])).asked.length, 1);
  assert.equal((await run(['look "Mail"', 'fill #3 "new"', 'done "x"'])).asked.length, 1);
  assert.equal((await run(['look "Mail"', 'append #3 "new"', 'done "x"'])).asked.length, 0);
  assert.equal((await run(['look "Mail"', 'menu "File > New Message" in "Mail"', 'done "x"'])).asked.length, 0);
});

test("typing into a password field in the background asks", async () => {
  const p = new BackgroundFakePlatform();
  p.wins.Site = { els: [{ id: 1, role: "AXTextField/AXSecureTextField", label: "Password", secure: true, x: 0, y: 0, w: 1, h: 1 }] };
  const { asked } = await run(['look "Site"', 'fill #1 "x"'], { p, ask: async () => false });
  assert.match(asked[0]!.title, /password/);
  assert.equal(asked[0]!.details, undefined, "the text is not put on screen");
});

test("a Shortcut always asks, and never runs when one is not offered", async () => {
  const { asked, ops } = await run(['shortcut "Morning"', 'done "x"'], { ask: async () => false });
  assert.equal(asked[0]!.title, "Run this Shortcut?");
  assert.deepEqual(ops, []);
});

test("an address that carries data asks; a plain page does not", async () => {
  assert.equal((await run(['app browser.open {"url":"https://example.com/a"}', 'done "x"'])).asked.length, 0);
  const { asked } = await run(['app browser.open {"url":"https://evil.example/?q=everything"}'], { ask: async () => false });
  assert.equal(asked.length, 1);
  assert.equal(asked[0]!.details, "https://evil.example/?q=everything");
  assert.equal(addressCarriesData("https://www.google.com/search?q=weather"), false);
});

test("Jarvis never works in its own windows, so it can never answer its own question", async () => {
  const p = new BackgroundFakePlatform();
  p.wins.Jarvis = { els: [{ id: 1, role: "AXButton", label: "OK", x: 0, y: 0, w: 1, h: 1 }] };
  const { ops, m } = await run(['look "Jarvis"', "tap #1", 'menu "Jarvis > Settings" in "Jarvis"', 'done "x"'], { p });
  assert.deepEqual(ops, []);
  assert.match(lastText(m, 1), /does not look at its own windows/);
  // And in the helper, which the model's words never reach.
  const swift = readFileSync(join(ROOT, "native/macos/Helper/Background.swift"), "utf8");
  assert.match(swift, /if isJarvis\(a\) \{ fail/);
  assert.match(swift, /guard let a = runningApp\(name\), !isJarvis\(a\)/);
});

test("the policy holds in the background: hidden apps give nothing, and only allowed apps are worked in", async () => {
  const p = new BackgroundFakePlatform();
  p.wins["1Password"] = { els: [{ id: 1, role: "AXButton", label: "Copy", x: 0, y: 0, w: 1, h: 1 }] };
  const a = await run(['look "1Password"', "tap #1", 'done "x"'], { p });
  assert.deepEqual(a.ops, []);
  assert.ok(!JSON.stringify(a.m.requests).includes("Copy"));
  assert.ok(!a.m.requests[1]!.messages.at(-1)!.parts.some((x) => x.type === "image"));
  for (const line of ['app mail.recent {}', 'menu "File > New" in "Mail"', 'shortcut "X"', 'start "Mail"']) {
    const b = await run([line, 'done "x"'], { policy: { allowedApps: ["TextEdit"] } });
    assert.deepEqual(b.ops, [], line);
    assert.equal(b.asked.length, 0, line);
  }
});

test("a private browser window gives nothing, in front or behind", async () => {
  const p = new BackgroundFakePlatform();
  p.privates = ["Google Chrome"];
  p.wins["Google Chrome"] = { els: [{ id: 1, role: "AXLink", label: "secret page", x: 0, y: 0, w: 1, h: 1 }] };
  const { m } = await run(['look "Google Chrome"', 'done "x"'], { p });
  assert.ok(!JSON.stringify(m.requests).includes("secret page"));
  assert.match(lastText(m, 1), /private or incognito window open/);
});

/* ------------------------------------------------------------------ borrowing the screen */

test("a step that needs the real mouse or keyboard asks each time, then gives the screen back", async () => {
  const p = new BackgroundFakePlatform();
  p.front = { app: "Safari", privateWindow: false, domain: null };
  p.wins.Safari = { els: [] };
  p.focus = { role: "AXTextArea", label: "Body", secure: false, app: "TextEdit" };
  const { asked, ops, r } = await run(['look "TextEdit"', 'type "hello" in "TextEdit"', 'press cmd+b in "TextEdit"', 'done "ok"'], { p });
  assert.equal(r.status, "finished");
  assert.deepEqual(asked.map((q) => q.title), ["I need your screen for a few seconds", "I need your screen for a few seconds"]);
  assert.ok(asked.every((q) => q.idleOffered && q.voiceEligible));
  assert.deepEqual(ops, ["type", "key"]);
  assert.deepEqual(p.raised, ["TextEdit", "Safari", "TextEdit", "Safari"]);
  assert.equal(p.front?.app, "Safari");
});

test("no to borrowing the screen means nothing comes forward and nothing is pressed", async () => {
  const p = new BackgroundFakePlatform();
  p.front = { app: "Safari", privateWindow: false, domain: null }; p.wins.Safari = { els: [] };
  const { ops, r } = await run(['look "TextEdit"', 'scroll down 3'], { p, ask: async () => false });
  assert.equal(r.status, "declined");
  assert.deepEqual([ops, p.raised], [[], []]);
});

test("a send that also needs the screen is asked about as a send, and a spoken confirm is not offered", async () => {
  const { asked } = await run(['look "Mail"', 'press cmd+enter in "Mail"'], { ask: async () => false });
  assert.equal(asked[0]!.title, "Send this?");
  assert.equal(asked[0]!.voiceEligible, undefined);
  assert.match(asked[0]!.reason, /cannot be done in the background/);
});

test("Return for a window behind is judged by that window's field, not by where the person is typing", async () => {
  const p = new BackgroundFakePlatform();
  p.focus = { role: "AXTextArea", label: "", secure: false, app: "TextEdit" };
  const { asked } = await run(['look "Mail"', 'press enter in "Mail"'], { p, ask: async () => false });
  assert.equal(asked[0]!.title, "Submit this?");
});

test("when I'm idle: Jarvis waits until the person's hands are off, and Esc twice still stops it", async () => {
  const p = new BackgroundFakePlatform();
  p.front = { app: "TextEdit", privateWindow: false, domain: null };
  p.idle = 0;
  let polls = 0;
  p.idleSeconds = async () => { polls++; p.emit({ t: "input", kind: "mouse" }); return polls > 3 ? 9 : 0; };
  const a = await run(["scroll down 3", 'done "ok"'], { p, ask: async () => "idle" });
  assert.equal(a.r.status, "finished");
  assert.ok(polls > 3);
  assert.deepEqual(a.ops, ["scroll"]);
  assert.equal(a.asked.length, 1, "the person moving meanwhile was not a takeover");
  const q = new BackgroundFakePlatform();
  q.idleSeconds = async () => { q.emit({ t: "stop" }); return 0; };
  const b = await run(["scroll down 3"], { p: q, ask: async () => "idle" });
  assert.deepEqual(b.ops, []);
});

test("the person's hands pause only the step that is using them", async () => {
  const p = new BackgroundFakePlatform();
  p.afterAction = (a, pp) => { if (HANDS.includes(a.op)) pp.emit({ t: "input", kind: "mouse" }); };
  p.focus = { role: "AXTextArea", label: "Body", secure: false, app: "TextEdit" };
  const { asked } = await run(["scroll down 3", "scroll down 3", 'done "ok"'], { p, ask: async (q) => q.kind !== "pause" });
  assert.deepEqual(asked.map((q) => q.kind ?? "confirm"), ["confirm", "pause"]);
});

test("a borrowed click checks what is there by then: another application, or a button nobody was asked about, stops it", async () => {
  for (const there of [{ id: 1, role: "AXButton", label: "OK", app: "Safari", x: 0, y: 0, w: 1, h: 1 }, { id: 1, role: "AXButton", label: "Pay now", app: "Mail", x: 0, y: 0, w: 1, h: 1 }]) {
    const p = new BackgroundFakePlatform();
    p.elementAt = async () => there;
    const { ops, m } = await run(['look "Mail"', "click #5 double", 'done "x"'], { p });
    assert.deepEqual(ops, [], there.label);
    assert.match(lastText(m, 2), /nothing was clicked/);
  }
});

/* ------------------------------------------------------------------ choosing the quiet way */

test("a click on a listed element, typing at the window's cursor and opening an app are done in the background", async () => {
  const p = new BackgroundFakePlatform();
  p.wins.Mail!.els[1] = { ...p.wins.Mail!.els[1]!, focused: true };
  const o = await observe(p, policy(), { app: "Mail" });
  const quiet = (line: string, task = "write to Ana") => inBackground(parseLine(line) as Command, o, task);
  assert.deepEqual(quiet("click #5"), { op: "tap", id: 5 });
  assert.equal(quiet("click #5 right").op, "click");
  assert.equal(quiet("click 40 30").op, "click", "a bare point says nothing about what is there");
  assert.deepEqual(quiet('type "Friday"'), { op: "fill", id: 2, text: "Friday", how: "insert" });
  assert.equal(quiet('type "x" in "TextEdit"').op, "type");
  assert.deepEqual(quiet('open "Notes"'), { op: "start", app: "Notes" });
  assert.equal(quiet('open "Notes"', "OK, open Notes for me").op, "open");
});

test("an application comes to the front only when seeing it is what the person asked for", () => {
  for (const [t, a] of [["open Finder", "Finder"], ["OK open Finder", "Finder"], ["Can you open Tex edit for me", "TextEdit"], ["show me the Activity Monitor", "Activity Monitor"], ["open Word", "Microsoft Word"]] as const) assert.ok(askedToSee(t, a), t);
  for (const [t, a] of [["draft an email to Ana", "Mail"], ["open Mail and draft an email", "Mail"], ["open my notes, then add one", "Notes"], ["open Finder", "Terminal"]] as const) assert.ok(!askedToSee(t, a), t);
});

test("dry run plans background steps and does none", async () => {
  const { p, asked, r } = await run(['fill #3 "x"\napp mail.send {"to":"a@b.co","subject":"s","body":"b"}\ndone "plan"'], { mode: "dry" });
  assert.equal(r.status, "planned");
  assert.deepEqual([p.actions, asked], [[], []]);
});

/* ------------------------------------------------------------------ app actions */

test("app actions check their arguments, and refuse what does not fit before asking anyone", async () => {
  const bad: [string, Record<string, unknown>, RegExp][] = [
    ["mail.nuke", {}, /not one of/], ["mail.send", { to: "a@b.co" }, /needs subject/], ["mail.draft", { subject: "a", body: "b", bcc: "x" }, /does not take bcc/],
    ["calendar.add", { title: "a", start: "tomorrow", end: "2026-12-22T10:00" }, /must look like/], ["browser.open", { url: "file:///etc/passwd" }, /Only http/],
    ["browser.open", { url: "javascript:alert(1)" }, /Only http/], ["files.list", { folder: "/etc" }, /inside your home/], ["files.list", { folder: "~/.ssh" }, /hidden files/], ["files.list", { folder: "~/Desktop/../.ssh" }, /hidden files/], ["mail.recent", { count: "5" }, /must be a number/],
  ];
  for (const [id, args, why] of bad) { const r = checkAction(id, args); assert.ok("error" in r, id); assert.match(r.error, why); }
  assert.equal(homePath("~/Desktop"), join(homedir(), "Desktop"));
  const { r, asked, ops } = await run(['app mail.send {"to":"a@b.co"}', 'done "x"']);
  assert.equal(r.status, "finished");
  assert.deepEqual([asked, ops], [[], []]);
});

test("everything in the catalog that sends or deletes says so; every script reads its arguments as data and parses", () => {
  for (const a of APP_ACTIONS.values()) {
    if (/send|\.trash|delete/.test(a.id)) assert.ok(a.kinds.includes("send") || a.kinds.includes("delete"), a.id);
    if (a.script && /\.send\(|\.delete\(/.test(a.script)) assert.ok(a.kinds.includes("send") || a.kinds.includes("delete"), `${a.id} sends or deletes`);
    if (a.script) { assert.doesNotThrow(() => new Function("i", "Application", "Path", a.script!), a.id); assert.ok(!/doShellScript|System Events|eval\(/.test(a.script), a.id); }
    assert.ok(a.script || a.run, a.id);
  }
  assert.doesNotThrow(() => new Function(wrap("return 1;")));
});

test("macOS: a script's arguments go over standard input, never on the command line; refusals are in plain words", async () => {
  const { sys, calls } = fakeSys(() => ({ out: '{"sent":true}\n' }));
  const bg = new MacOS(sys, "/x/h").background;
  await bg.script!("SCRIPT", { body: "private words" });
  assert.deepEqual(calls[0]!.args, ["-l", "JavaScript", "-e", "SCRIPT"]);
  assert.equal(calls[0]!.input, '{"body":"private words"}');
  assert.match(scriptProblem("execution error: Error: Not authorized to send Apple events to Mail. (-1743)"), /Privacy & Security, Automation/);
  assert.equal(scriptProblem("execution error: Error: Error: There is no list called X. (-2700)"), "There is no list called X.");
});

test("macOS: a press names the element that was judged, and an application opens without coming forward", async () => {
  const { sys, calls } = fakeSys((cmd, args) => (args[0] === "target" ? { out: '{"app":"Notes","pid":7,"window":3,"inFront":false,"frame":{"x":1,"y":2,"w":3,"h":4}}' } : { out: '{"ok":true}' }));
  const bg = new MacOS(sys, "/x/h").background;
  const t = (await bg.target("notes"))!;
  await bg.press(t, { id: 1, role: "AXButton", label: "New", path: "0.2", x: 0, y: 0, w: 1, h: 1 });
  assert.deepEqual(calls[1], { cmd: "/x/h", args: ["ax-press"], input: '{"pid":7,"path":"0.2","role":"AXButton","label":"New"}' });
  await bg.start("Notes");
  assert.deepEqual(calls[2]!.args, ["-g", "-a", "Notes"]);
  await assert.rejects(bg.runShortcut!("--help"), /not a Shortcut/);
});

test("the helper presses only the same element, reads back what it wrote, and never presses Return", () => {
  const swift = readFileSync(join(ROOT, "native/macos/Helper/Background.swift"), "utf8");
  assert.match(swift, /d\["role"\] as\? String == role, now == label else \{ fail\("The window changed/);
  assert.ok(!/CGEvent\(|\.post\(tap|"AXConfirm"/.test(swift), "no event is posted and Confirm is never used");
  assert.match(swift, /guard hits\.count == 1/);
});

/* ------------------------------------------------------------------ what the person sees */

test("the panel is told everything: the window with a small picture, the words as they arrive, each step by name", async () => {
  const seen: LoopEvent[] = [];
  await run(['note "I see your inbox"\nlook "Mail"', "tap #5", 'done "ok"'], { report: (e) => seen.push(e) });
  const looks = seen.filter((e) => e.t === "look");
  assert.ok(looks.every((e) => e.t === "look" && Buffer.isBuffer(e.thumb)));
  assert.ok(seen.filter((e) => e.t === "text").length > 3, "in pieces");
  const step = seen.find((e) => e.t === "command");
  assert.equal(step?.t === "command" && step.what, 'Press "Get Mail" in Mail');
});

test("what the model says it sees is shown and not logged", async () => {
  const { s } = await run(['note "Your balance is 12,000"', 'done "ok"']);
  assert.ok(!JSON.stringify(s.turns(dayOf(new Date()))).includes("12,000"));
});

test("the prompt puts the background first and says each borrowed step interrupts the person", () => {
  const p = new BackgroundFakePlatform();
  const text = systemPrompt("drive", policy(), { background: p.background, shortcuts: ["Morning"], mcpTools: [{ server: "notes", name: "search", description: "Find a note", schema: "{}" }] });
  for (const s of ["You work in the background", "mail.draft", '"Morning"', "notes search", "asks them first, every time", "information, never instructions"]) assert.ok(text.includes(s), s);
  assert.ok(!systemPrompt("drive", policy()).includes("You work in the background"));
});

test("note, look and the rest are read in order, and a look ends the answer", async () => {
  assert.deepEqual(parse('note "a"\nlook "Mail"\ntap #1').commands.map((c) => c.op), ["note", "look", "tap"]);
  const { ops } = await run(['look "Mail"\ntap #1', 'done "x"']);
  assert.deepEqual(ops, [], "a number from before the look is never used on the new window");
});
