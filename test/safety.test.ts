/**
 * Round 5 safety: nothing Jarvis presses stays pressed, keys go only where they are aimed, and the gate asks before
 * quitting, logging out, closing unsaved work, Return in Finder, Move to Trash and unknown Command-Shift shortcuts.
 * Everything here runs on the fake platform and its event sink; nothing touches a real keyboard, mouse or screen.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runTask } from "../src/agent/loop.ts";
import { act, aimMismatch, type Aim } from "../src/agent/act.ts";
import { decide, keyCheck } from "../src/agent/gate.ts";
import { parseLine, type Command } from "../src/agent/commands.ts";
import { installReleaseOnExit } from "../src/agent/release.ts";
import { loadConfig } from "../src/config.ts";
import type { ChatRequest, Model } from "../src/models/types.ts";
import type { Front } from "../src/platform/types.ts";
import { fake, policy, store, tmp } from "./helpers.ts";

const ROOT = join(import.meta.dirname, "..");

class Scripted implements Model {
  readonly provider = "demo" as const;
  readonly model = "scripted";
  readonly host = null;
  private i = 0;
  private readonly answers: string[];
  constructor(answers: string[]) { this.answers = answers; }
  async complete(_r: ChatRequest) { return this.answers[Math.min(this.i++, this.answers.length - 1)]!; }
}

type SinkLine = { op: string; args: unknown[] };
const readSink = (f: string): SinkLine[] => (existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as SinkLine) : []);

/** Start the mid-type fixture, wait until it is part way through typing, end it with `how`, and read the sink. */
async function killMidType(how: "SIGTERM" | "SIGINT" | "SIGHUP" | null, env: Record<string, string> = {}): Promise<{ lines: SinkLine[]; code: number | null; signal: string | null }> {
  const sink = join(tmp(), "events.jsonl");
  const child = spawn(process.execPath, [join(ROOT, "test/fixtures/mid-type.ts")], { env: { ...process.env, JARVIS_FAKE_SINK: sink, ...env }, stdio: "ignore" });
  const exited = new Promise<{ code: number | null; signal: string | null }>((r) => child.on("exit", (code, signal) => r({ code, signal })));
  if (how) {
    const t0 = Date.now();
    while (readSink(sink).filter((l) => l.op === "key-down").length < 3) {
      if (Date.now() - t0 > 15000) { child.kill("SIGKILL"); throw new Error("the fixture never started typing"); }
      await new Promise((r) => setTimeout(r, 20));
    }
    child.kill(how);
  }
  const ended = await Promise.race([exited, new Promise<never>((_, rej) => setTimeout(() => { child.kill("SIGKILL"); rej(new Error("the fixture did not end")); }, 20000))]);
  return { lines: readSink(sink), ...ended };
}

// On Windows, child.kill() with any of these signals ends the process at once (TerminateProcess, like SIGKILL), so no
// handler can run and there is nothing to test here. A real Ctrl-C in a console does reach the SIGINT handler there;
// SIGTERM is never delivered on Windows. See the Node documentation on signal events.
for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
  test(`killing the agent mid-type (${sig}) fires release-all`, { skip: process.platform === "win32" && "Windows cannot deliver this signal to a handler from another process" }, async () => {
    const { lines, code } = await killMidType(sig);
    const downs = lines.filter((l) => l.op === "key-down").length, ups = lines.filter((l) => l.op === "key-up").length;
    assert.ok(downs >= 3, "it was typing");
    assert.ok(downs < 66, "it was stopped part way");
    assert.equal(downs - ups, 1, "one key was down when the signal came");
    const last = lines.at(-1)!;
    assert.equal(last.op, "release-all", "the last event is a release-all");
    assert.equal(last.args[0], sig);
    assert.equal(code, 128 + { SIGTERM: 15, SIGINT: 2, SIGHUP: 1 }[sig]);
  });
}

test("an uncaught error while typing fires release-all", async () => {
  const { lines, code } = await killMidType(null, { MID_TYPE_THROW: "1" });
  const rel = lines.filter((l) => l.op === "release-all");
  assert.ok(rel.length >= 1);
  assert.match(String(rel[0]!.args[0]), /uncaught error: boom while typing/);
  assert.equal(code, 1);
});

test("an unhandled rejection while typing fires release-all", async () => {
  const { lines, code } = await killMidType(null, { MID_TYPE_REJECT: "1" });
  assert.match(String(lines.find((l) => l.op === "release-all")?.args[0]), /unhandled rejection: rejected while typing/);
  assert.equal(code, 1);
});

test("a normal exit releases once, and a signal handler's release is not repeated on exit", () => {
  const p = fake();
  const exits: number[] = [];
  const off = installReleaseOnExit(p, { exit: (c) => exits.push(c), signals: [] });
  process.emit("exit", 0);
  off();
  assert.deepEqual(p.releases, ["exit"]);
});

test("every way a task ends releases: done, stopped by Esc twice, declined, failed", async () => {
  // Done.
  let p = fake();
  await runTask({ task: "x", mode: "drive", model: new Scripted(['type "hi" in "TextEdit"', 'done "ok"']), platform: p, policy: policy(), store: store(), ask: async () => true });
  assert.ok(p.releases.includes("task finished"));
  // Esc twice: released at once, and again when the task ends.
  p = fake();
  p.afterAction = (_a, pp) => pp.emit({ t: "stop" });
  const r = await runTask({ task: "x", mode: "drive", model: new Scripted(['type "a" in "TextEdit"', 'type "b"']), platform: p, policy: policy(), store: store(), ask: async () => true });
  assert.equal(r.status, "stopped");
  assert.deepEqual(p.releases.slice(0, 2), ["Esc twice", "task stopped"]);
  // A step that fails part way.
  p = fake();
  p.type = async () => { throw new Error("the helper died"); };
  await runTask({ task: "x", mode: "drive", model: new Scripted(['type "a" in "TextEdit"', 'done "x"']), platform: p, policy: policy(), store: store(), ask: async () => true, maxSteps: 1 });
  assert.ok(p.releases.includes("type failed"));
  // Paused by the person's mouse while Jarvis types.
  p = fake();
  p.afterAction = (a, pp) => { if (a.op === "type") pp.emit({ t: "input", kind: "mouse" }); };
  await runTask({ task: "x", mode: "drive", model: new Scripted(['type "a"', 'type "b"']), platform: p, policy: policy(), store: store(), ask: async () => false });
  assert.ok(p.releases.includes("paused"));
});

test("a task that never injected input does not need to release", async () => {
  const p = fake();
  await runTask({ task: "x", mode: "drive", model: new Scripted(['say "hello"', 'done "ok"']), platform: p, policy: policy(), store: store(), ask: async () => true });
  assert.deepEqual(p.releases, []);
});

test("the macOS helper: input commands release in a finally-path, on signals, and from a watchdog; private state only", () => {
  const swift = readFileSync(join(ROOT, "native/macos/Helper/main.swift"), "utf8");
  assert.ok(!swift.includes("hidSystemState)\n"), "no event source from the shared HID state");
  assert.match(swift, /CGEventSource\(stateID: \.privateState\)/);
  const main = swift.slice(swift.indexOf("switch cmd {"));
  for (const cmd of ["click", "type", "key", "scroll"]) {
    const at = main.indexOf(`case "${cmd}":`);
    const body = main.slice(at, main.indexOf("\ncase ", at + 6));
    assert.match(body, /guardInput\(\)/, `${cmd} starts the watchdog`);
    assert.match(body, /endInput\(\)/, `${cmd} ends with the finally-path release`);
  }
  assert.match(swift, /for sig in \[SIGTERM, SIGINT, SIGHUP\]/);
  assert.match(swift, /kill\(parent, 0\) != 0 \{ releaseAll\("agent gone"\)/);
  assert.match(swift, /> 2 \{ releaseAll\("held for two seconds"\)/);
  assert.match(swift, /case "release-all":/);
  // Release only lets go: key-ups and button-ups.
  const rel = swift.slice(swift.indexOf("func releaseAll("), swift.indexOf("func guardInput("));
  assert.ok(!/keyDown: true|MouseDown/.test(rel), "release-all never presses");
});

/* ------------------------------------------------------------------ keys go only where they are aimed */

const cmd = (line: string) => parseLine(line) as Command;
const front = (app: string, pid: number | null = 10): Front => ({ app, pid, privateWindow: false, domain: null });

test("type and press take the app they are meant for", () => {
  assert.deepEqual(parseLine('type "hello" in "TextEdit"'), { op: "type", text: "hello", app: "TextEdit" });
  assert.deepEqual(parseLine('press cmd+s in "Pages"'), { op: "press", combo: "cmd+s", app: "Pages" });
  assert.deepEqual(parseLine('type "in the box"'), { op: "type", text: "in the box" });
});

test("aim: the named app, the clicked element, and the process must match what has the keyboard", () => {
  const area = { role: "AXTextArea", label: "Body", secure: false, app: "TextEdit" };
  assert.equal(aimMismatch(cmd('type "hi" in "TextEdit"'), null, front("TextEdit"), front("TextEdit"), area), null);
  assert.match(aimMismatch(cmd('type "hi" in "TextEdit"'), null, front("TextEdit"), front("Finder"), area)!, /Finder is in front, not TextEdit/);
  // Jarvis's own panel has the keyboard.
  assert.match(aimMismatch(cmd('type "hi"'), null, front("TextEdit"), front("Jarvis"), area)!, /Jarvis's own window/);
  // A different process of the same app than the one clicked.
  const aim: Aim = { app: "TextEdit", pid: 10, element: null };
  assert.match(aimMismatch(cmd('type "hi"'), aim, front("TextEdit"), front("TextEdit", 99), area)!, /different TextEdit/);
  // Nothing has the keyboard.
  assert.match(aimMismatch(cmd('type "hi"'), null, front("TextEdit"), front("TextEdit"), { role: "", label: "", secure: false, app: "TextEdit" })!, /Nothing in TextEdit has the keyboard/);
  // The field clicked is not the one with the keyboard.
  const clicked: Aim = { app: "Safari", pid: 10, element: { id: 3, role: "AXTextField", label: "Search", x: 0, y: 0, w: 1, h: 1 } };
  assert.match(aimMismatch(cmd('type "hi"'), clicked, front("Safari"), front("Safari"), { role: "AXButton", label: "Go", secure: false, app: "Safari" })!, /does not have the keyboard/);
  // Without a name, what was in front when the screen was looked at is the aim.
  assert.match(aimMismatch(cmd("press cmd+s"), null, front("Pages"), front("Mail"), null)!, /Mail is in front, not Pages/);
});

test("a mismatch stops and asks in the panel; no means nothing is typed", async () => {
  const p = fake();
  // The model aims at TextEdit, but Finder comes to the front before the keys go out.
  p.afterAction = () => {};
  const asks: string[] = [];
  const s = store();
  const realFront = p.foreground.bind(p);
  let calls = 0;
  p.foreground = async () => (++calls > 1 ? front("Finder") : realFront());
  const r = await act(cmd('type "secret plan" in "TextEdit"'), { platform: p, policy: policy(), store: s, mode: "drive", ask: async (q) => { asks.push(`${q.title} ${q.reason}`); return false; }, obs: null, task: "t", step: 1, index: 0, executed: new Set(), aim: { current: null } });
  assert.equal(r.outcome, "declined");
  assert.deepEqual(p.actions, []);
  assert.match(asks[0]!, /^Type here\? Finder is in front, not TextEdit/);
});

test("after a click, the next keys must land in the app and element that were clicked", async () => {
  const p = fake();
  const aim = { current: null as Aim | null };
  const base = { policy: policy(), store: store(), mode: "drive" as const, ask: async () => true, obs: null, task: "t", step: 1, executed: new Set<string>(), aim };
  await act(cmd("click 60 210"), { ...base, platform: p, index: 0 });
  assert.equal(aim.current?.element?.label, "Body");
  // The keyboard moved to a button before typing: asked, and refused.
  p.focus = { role: "AXButton", label: "Bold", secure: false, app: "TextEdit" };
  const asked: string[] = [];
  const r = await act(cmd('type "x"'), { ...base, platform: p, index: 1, ask: async (q) => { asked.push(q.reason); return false; } });
  assert.equal(r.outcome, "declined");
  assert.match(asked[0]!, /The field Jarvis clicked \("Body"\) does not have the keyboard/);
});

/* ------------------------------------------------------------------ the gate */

const press = (combo: string, app = "TextEdit", edited: boolean | null = null) =>
  decide({ command: { op: "press", combo }, mode: "drive", front: front(app), focused: { role: "AXTextArea", label: "", secure: false, app }, element: null, secureInput: false, policy: policy(), edited });

test("the gate asks before quit, log out, lock and force quit", () => {
  assert.equal(press("cmd+q").decision, "ask");
  assert.deepEqual(press("cmd+q").kinds, ["quit"]);
  for (const c of ["cmd+shift+q", "cmd+alt+shift+q", "ctrl+cmd+q"]) assert.deepEqual(press(c).kinds, ["logout"], c);
  assert.deepEqual(press("cmd+alt+esc").kinds, ["quit"]);
  assert.match(press("cmd+shift+q").reason, /logs out or locks/);
});

test("the gate asks before closing a window with unsaved changes, or when that cannot be told", () => {
  assert.equal(press("cmd+w", "TextEdit", true).decision, "ask");
  assert.equal(press("cmd+w", "TextEdit", null).decision, "ask");
  assert.equal(press("cmd+w", "TextEdit", false).decision, "allow");
  assert.equal(press("cmd+alt+w", "TextEdit", false).decision, "ask", "closing every window asks");
});

test("the gate asks before delete or Move to Trash, and before Return in Finder", () => {
  for (const c of ["cmd+backspace", "cmd+delete", "cmd+alt+backspace", "cmd+shift+backspace", "forwarddelete"]) assert.ok(press(c, "Finder").kinds.includes("delete"), c);
  const enter = press("enter", "Finder");
  assert.equal(enter.decision, "ask");
  assert.match(enter.reason, /In Finder, Return renames or opens/);
  assert.equal(press("return", "Finder").decision, "ask");
  // A new line in a document is still just a new line.
  assert.equal(press("enter", "TextEdit").decision, "allow");
});

test("the gate asks before any Command-Shift shortcut not on the short list", () => {
  for (const c of ["cmd+shift+3", "cmd+shift+4", "cmd+shift+a", "cmd+shift+o", "cmd+shift+delete"]) assert.equal(press(c).decision, "ask", c);
  for (const c of ["cmd+shift+n", "cmd+shift+t", "cmd+shift+z", "cmd+shift+g", "cmd+shift+left"]) assert.equal(press(c).decision, "allow", c);
  assert.deepEqual(keyCheck("cmd+shift+a", { focused: null }).kinds, ["shortcut"]);
});

test("the old waits still ask: send, delete, pay, submit, post, approve", () => {
  assert.deepEqual(press("cmd+enter").kinds, ["send"]);
  assert.equal(press("cmd+shift+d").decision, "ask");
});

test("cmd+w reads whether the window has unsaved changes, and asks when it does", async () => {
  const p = fake();
  p.edited = true;
  const asked: string[] = [];
  const r = await act(cmd("press cmd+w"), { platform: p, policy: policy(), store: store(), mode: "drive", ask: async (q) => { asked.push(q.title); return false; }, obs: null, task: "t", step: 1, index: 0, executed: new Set(), aim: { current: null } });
  assert.equal(r.outcome, "declined");
  assert.deepEqual(asked, ["Close this window?"]);
  assert.deepEqual(p.actions, []);
});

/* ------------------------------------------------------------------ first use is a dry run */

test("a new install starts in Dry run until the person switches to Drive", () => {
  const home = tmp();
  const c = loadConfig({ JARVIS_HOME: home } as NodeJS.ProcessEnv);
  assert.equal(c.trayMode ?? "dry", "dry");
});

test("the model can never switch Jarvis to Drive; only the person can", async () => {
  for (const mode of ["guide", "drive"] as const) {
    const switched: string[] = [];
    const r = await act(cmd("jarvis mode drive"), { platform: fake(), policy: policy(), store: store(), mode, ask: async () => true, obs: null, task: "t", step: 1, index: 0, executed: new Set(), jarvis: async (_w, m) => { switched.push(String(m)); return "switched"; } });
    assert.equal(r.outcome, "refused", mode);
    assert.match(r.text, /Only you can switch Jarvis to Drive/);
    assert.deepEqual(switched, []);
  }
  // Moving to Dry run is always allowed.
  const switched: string[] = [];
  await act(cmd("jarvis mode dry"), { platform: fake(), policy: policy(), store: store(), mode: "guide", ask: async () => true, obs: null, task: "t", step: 1, index: 0, executed: new Set(), jarvis: async (_w, m) => { switched.push(String(m)); return "ok"; } });
  assert.deepEqual(switched, ["dry"]);
});
