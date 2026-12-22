/**
 * Show it once, it repeats it (PREVIEW).
 *
 * Recording: while the person does a task, Jarvis writes it as turns (actor: person) using only what accessibility
 * gives: the application, the element (its role and label) and the action (a click, a shortcut, an app switch, and
 * how many characters were typed). It never records typed text, unless the person turns on typed-text capture for
 * that one recording, and Jarvis says so when the recording starts. Even then, nothing typed into a password field.
 * Esc twice ends the recording.
 *
 * Replaying: the recording becomes a task, with new inputs for the typed steps, and goes through the model and the
 * gate like any other task.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import type { Store, Turn } from "../activity/store.ts";
import type { InputEvent, Platform } from "../platform/types.ts";

export const NAME = /^[a-z0-9][a-z0-9-]{0,40}$/;

export function recordingsDir(store: Store): string {
  const d = join(store.root, "recordings");
  mkdirSync(d, { recursive: true, mode: 0o700 });
  return d;
}

export function listRecordings(store: Store): { name: string; steps: number; at: string | null; captureText: boolean }[] {
  const d = recordingsDir(store);
  return readdirSync(d).filter((f) => f.endsWith(".jsonl")).map((f) => {
    const turns = readRecording(store, f.slice(0, -6));
    return { name: f.slice(0, -6), steps: turns.filter((t) => !t.kind.startsWith("record.")).length, at: turns[0]?.at ?? null, captureText: turns[0]?.detail?.captureText === true };
  });
}

export function readRecording(store: Store, name: string): Turn[] {
  if (!NAME.test(name)) throw new Error("A recording's name is lowercase letters, digits and dashes.");
  const p = join(recordingsDir(store), `${name}.jsonl`);
  if (!existsSync(p)) throw new Error(`There is no recording called "${name}".`);
  return readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Turn);
}

/** One input event as a turn of the recording, or null when it is not part of one. */
export function eventTurn(e: InputEvent, captureText: boolean): { kind: string; summary: string; detail: Record<string, unknown> } | null {
  switch (e.t) {
    case "app": return { kind: "app", summary: `Switched to ${e.app}`, detail: { app: e.app } };
    case "click": {
      const el = e.element;
      const what = el?.label ? `"${el.label}"` : el?.role ? `a ${el.role}` : "something unreadable";
      return { kind: "click", summary: `${e.button === "right" ? "Right-clicked" : "Clicked"} ${what}${e.app ? ` in ${e.app}` : ""}`, detail: { app: e.app, element: el ? { role: el.role, label: el.label } : null, button: e.button } };
    }
    case "shortcut": return { kind: "shortcut", summary: `Pressed ${e.combo}${e.app ? ` in ${e.app}` : ""}`, detail: { app: e.app, combo: e.combo } };
    case "typed": {
      const keep = captureText && !e.secure && typeof e.text === "string";
      return {
        kind: "typed",
        summary: e.secure ? `Typed ${e.chars} characters into a password field (not recorded)` : keep ? `Typed "${e.text}"` : `Typed ${e.chars} characters (not recorded)`,
        detail: { app: e.app, chars: e.chars, secure: e.secure, ...(keep ? { text: e.text } : {}) },
      };
    }
    default: return null;
  }
}

export type Recorder = { stop(): void; done: Promise<number> };

export async function startRecording(name: string, platform: Platform, store: Store, opts: { captureText: boolean; onTurn?: (t: Turn) => void }): Promise<Recorder> {
  if (!NAME.test(name)) throw new Error("A recording's name is lowercase letters, digits and dashes.");
  const path = join(recordingsDir(store), `${name}.jsonl`);
  if (existsSync(path)) throw new Error(`A recording called "${name}" already exists.`);
  let seq = 0;
  const write = (kind: string, summary: string, detail: Record<string, unknown>) => {
    const t: Turn = { seq: ++seq, at: new Date().toISOString(), kind, summary, detail: { recording: name, ...detail }, actor: "person" };
    appendFileSync(path, JSON.stringify(t) + "\n", { mode: 0o600 });
    store.turn(`record.${kind}`, summary, { recording: name }, "person");
    opts.onTurn?.(t);
  };
  let finish!: (n: number) => void;
  const done = new Promise<number>((r) => { finish = r; });
  let ended = false;
  const front = await platform.foreground();
  write("record.start", opts.captureText ? "Recording started, with typed text captured" : "Recording started", { captureText: opts.captureText, app: front?.app ?? null });
  if (front?.app) write("app", `Started in ${front.app}`, { app: front.app });
  const end = () => {
    if (ended) return;
    ended = true;
    watcher.stop();
    write("record.end", "Recording ended", {});
    finish(seq);
  };
  const watcher = await platform.watch((e) => {
    if (ended) return;
    if (e.t === "stop") return end();
    const t = eventTurn(e, opts.captureText);
    if (t) write(t.kind, t.summary, t.detail);
  }, { record: true, captureText: opts.captureText });
  return { stop: end, done };
}

/**
 * The recording as a task in plain steps, with the new inputs given to the typed steps in order. A typed step with no
 * new input uses what was captured, if anything was; otherwise Jarvis asks.
 */
export function taskFromRecording(turns: readonly Turn[], inputs: readonly string[]): { task: string; context: string; missing: number } {
  const steps: string[] = [];
  let i = 0, missing = 0, app: string | null = null;
  for (const t of turns) {
    const d = t.detail as Record<string, unknown>;
    if (t.kind === "app" || (t.kind === "record.start" && d.app)) {
      const a = String(d.app);
      if (a !== app) { steps.push(`open ${a}`); app = a; }
    } else if (t.kind === "click") {
      const el = d.element as { role: string; label: string } | null;
      if (el?.label) steps.push(`click ${el.label}`);
      else if (el?.role) steps.push(`click the ${el.role}`);
    } else if (t.kind === "shortcut") steps.push(`press ${String(d.combo)}`);
    else if (t.kind === "typed") {
      if (d.secure) { steps.push("ask the person to type their password"); continue; }
      const v = inputs[i++] ?? (typeof d.text === "string" ? d.text : null);
      if (v === null) { missing++; steps.push("ask what to type here"); } else steps.push(`type ${JSON.stringify(v)}`);
    }
  }
  const context = [
    "The person showed you this task once. What they did, in order:",
    ...turns.filter((t) => !t.kind.startsWith("record.")).map((t, n) => `  ${n + 1}. ${t.summary}`),
    inputs.length ? `Use these new inputs, in order, wherever they typed: ${inputs.map((x) => JSON.stringify(x)).join(", ")}.` : "",
    "Repeat it on the screen as it is now. The screen may differ from when it was recorded.",
  ].filter(Boolean).join("\n");
  return { task: steps.join(", then "), context, missing };
}
