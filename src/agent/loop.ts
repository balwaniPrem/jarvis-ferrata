/**
 * The agent loop: look at the screen, ask the model, read its commands, pass each through the gate, run it, take a
 * fresh look, and go round until the model says done or asks, the steps run out, or the person stops it.
 *
 *   Dry run   one look and one plan; every command is checked by the gate and nothing runs. The default.
 *   Drive     acts. The person's keyboard and mouse are watched: touching them pauses Jarvis, Esc twice stops it.
 *             If they cannot be watched, Drive does not start.
 *   Guide     points and explains on screen; never acts.
 *
 * Every step is recorded as turns (person or agent) on this computer.
 */
import { randomUUID } from "node:crypto";
import { act, type ActContext, type Aim, type Asker } from "./act.ts";
import { releaseQuietly } from "./release.ts";
import { destination, browserStep } from "./navigation.ts";
import { ACTING, describe, parse } from "./commands.ts";
import type { Mode } from "./gate.ts";
import { observe, type Observation } from "./observe.ts";
import { observationText, systemPrompt } from "./prompt.ts";
import type { Store } from "../activity/store.ts";
import type { Message, Model } from "../models/types.ts";
import type { Policy } from "../policy.ts";
import type { InputEvent, Platform, Watcher } from "../platform/types.ts";

export type LoopEvent =
  | { t: "look"; step: number; app: string | null; picture: boolean; elements: number; notes: string[] }
  | { t: "plan"; step: number; lines: string[]; ignored: { line: string; why: string }[] }
  | { t: "command"; step: number; command: string; decision: string; outcome: string; text: string }
  | { t: "say"; text: string }
  | { t: "paused"; why: string }
  | { t: "resumed" }
  | { t: "end"; status: Status; summary: string };

export type Status = "finished" | "planned" | "asked" | "stopped" | "declined" | "steps" | "failed" | "refused";
export type RunResult = { task: string; status: Status; summary: string; steps: number; question?: string };

export type RunOptions = {
  task: string;
  mode: Mode;
  model: Model;
  platform: Platform;
  policy: Policy;
  store: Store;
  ask: Asker;
  /** The person's answer to a model's question. Null ends the task with status "asked". */
  answer?: (question: string) => Promise<string | null>;
  report?: (e: LoopEvent) => void;
  maxSteps?: number;
  maxWidth?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Set by the caller to stop from outside (the menu bar's Stop). */
  takeGuidance?: () => string[];
  stopSignal?: { stopped: boolean };
  /** Turns of a recording this task replays, or the conversation so far. */
  context?: string;
  /** Jarvis's own commands, when the menu bar app runs the task. */
  jarvis?: ActContext["jarvis"];
};

/** Pictures are big: only the newest look keeps its picture in what is sent. */
export function compact(history: Message[]): Message[] {
  const lastImage = history.length - 1;
  return history.map((m, i) => (i === lastImage ? m : { ...m, parts: m.parts.map((p) => (p.type === "image" ? { type: "text" as const, text: "(an earlier picture of the screen, not sent again)" } : p)) }));
}

export async function runTask(o: RunOptions): Promise<RunResult> {
  const task = randomUUID();
  const report = o.report ?? (() => {});
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const maxSteps = o.mode === "drive" ? (o.maxSteps ?? 15) : 1;
  o.store.turn("task", o.task, { task, text: o.task, mode: o.mode, provider: o.model.provider, model: o.model.model }, "person");
  const executed = o.store.executedKeys();
  const aim: { current: Aim | null } = { current: null };
  const stop = o.stopSignal ?? { stopped: false };
  let inPrompt = false;
  let settlePointerUntil = 0;
  let revised = false;
  let paused: string | null = null;
  let ignoreInputUntil = 0;
  // The person's mouse or keys pause Jarvis only while Jarvis itself is moving the pointer or pressing keys, and for
  // a second after. Planning, model calls, opening an app and waiting are never paused by a hand on the mouse.
  let armedUntil = 0;
  let watcher: Watcher | null = null;

  let injected = false;
  const end = async (status: Status, summary: string, steps: number, question?: string): Promise<RunResult> => {
    watcher?.stop();
    // However a task ends (done, stopped, Esc twice, an error), nothing it pressed stays pressed.
    if (injected) await releaseQuietly(o.platform, `task ${status}`);
    o.store.turn("task.end", summary, { task, status, steps }, "agent");
    report({ t: "end", status, summary });
    return { task: o.task, status, summary, steps, ...(question ? { question } : {}) };
  };

  if (o.mode === "drive") {
    try {
      watcher = await o.platform.watch((e: InputEvent) => {
        if (e.t === "stop") { stop.stopped = true; void releaseQuietly(o.platform, "Esc twice"); }
        else if (e.t === "input" && !inPrompt && !(e.kind === "move" && Date.now() < settlePointerUntil) && Date.now() < armedUntil && Date.now() > ignoreInputUntil && !paused) paused = e.kind === "key" ? "you used the keyboard" : "you moved the mouse";
      });
    } catch (e) {
      return end("refused", `Jarvis did not start: it cannot watch for Esc twice or for you taking over. ${(e as Error).message}`, 0);
    }
  }

  /** Waits out a pause: the person says whether to go on. Returns false to stop. */
  const settlePause = async (): Promise<boolean> => {
    if (!paused) return true;
    await releaseQuietly(o.platform, "paused");
    report({ t: "paused", why: paused });
    o.store.turn("pause", `Paused: ${paused}`, { task }, "person");
    const go = await o.ask({ title: `Paused because ${paused}.`, action: "", body: "", reason: "", allowLabel: "Continue", denyLabel: "Stop", kind: "pause" });
    paused = null;
    ignoreInputUntil = Date.now() + 800;
    if (!go) { stop.stopped = true; return false; }
    report({ t: "resumed" });
    return true;
  };

  const system = systemPrompt(o.mode, o.policy);
  const history: Message[] = [];
  let notes: string[] = o.context ? [o.context] : [];
  let obs: Observation | null = null;

  for (let step = 1; step <= maxSteps; step++) {
    if (stop.stopped) return end("stopped", "Stopped: Esc was pressed twice, or you chose to stop.", step - 1);
    if (!(await settlePause())) return end("stopped", "Stopped at your word.", step - 1);

    const steering = o.takeGuidance?.() ?? [];
    if (steering.length) revised = true;
    if (steering.length) notes.push("The user updated the task. Follow the newest instruction within the existing permissions: " + JSON.stringify(steering));
    obs = await observe(o.platform, o.policy, { maxWidth: o.maxWidth });
    report({ t: "look", step, app: obs.front?.app ?? null, picture: !!obs.frame, elements: obs.elements?.length ?? 0, notes: obs.notes });
    const host = !revised && o.platform.openHomepage && o.mode === "drive" ? destination(o.task, obs.front) : null;
    if (host) notes.push(`The user requested a homepage. Return only open "https://${host}/" to navigate in the current browser. No keyboard, clicks or Return needed.`);
    const parts: Message["parts"] = [{ type: "text", text: observationText(o.task, o.mode, obs, notes) }];
    if (obs.frame) parts.push({ type: "image", mime: obs.frame.mime, data: obs.frame.bytes.toString("base64") });
    history.push({ role: "user", parts });
    notes = [];

    let answer: string;
    try {
      answer = await o.model.complete({ system, messages: compact(history) });
    } catch (e) {
      return end("failed", `The model did not answer: ${(e as Error).message}`, step);
    }
    if (stop.stopped) return end("stopped", "Stopped.", step);
    const corrections = o.takeGuidance?.() ?? [];
    if (corrections.length) {
      revised = true;
      history.push({ role: "assistant", parts: [{ type: "text", text: "Plan discarded before execution." }] });
      notes.push("User correction. Replan from the current screen within the existing permissions: " + JSON.stringify(corrections));
      continue;
    }
    history.push({ role: "assistant", parts: [{ type: "text", text: answer }] });
    const plan = parse(answer);
    if (host && obs.front) {
      const proposed = plan.commands.map(c => browserStep(c, host, obs!.front!.app)).find(Boolean);
      if (proposed) plan.commands = [proposed];
      else if (plan.commands.some(c => ACTING.has(c.op) || c.op === "done" || c.op === "jarvis")) {
        if (step >= 3) return end("failed", "The model did not select the requested website. No input was sent.", step);
        notes.push("No action ran. Use the requested HTTPS homepage command.");
        continue;
      }
    }
    report({ t: "plan", step, lines: plan.commands.map((c) => describe(c)), ignored: plan.ignored });
    o.store.turn("plan", plan.commands.map((c) => describe(c)).join("; ").slice(0, 300) || "(no commands)", { task, step, commands: plan.commands.length, ignored: plan.ignored.length }, "agent");
    if (plan.ignored.length) notes.push(`These lines were not commands and were ignored: ${plan.ignored.map((i) => `${JSON.stringify(i.line)} (${i.why})`).join("; ")}`);
    if (!plan.commands.length) {
      if (o.mode !== "drive") return end("planned", "The model gave no commands.", step);
      continue;
    }

    for (let i = 0; i < plan.commands.length; i++) {
      const c = plan.commands[i]!;
      if (stop.stopped) return end("stopped", "Stopped: Esc was pressed twice, or you chose to stop.", step);

      // A finished task is finished: a pause never lands after the last step is done.
      if (c.op === "done") {
        o.store.turn("done", c.text || "Done.", { task }, "agent");
        return end(o.mode === "dry" ? "planned" : "finished", c.text || "Done.", step);
      }
      if (c.op === "ask") {
        o.store.turn("ask", c.text, { task }, "agent");
        if (o.mode === "dry") return end("planned", `The plan ends with a question: ${c.text}`, step, c.text);
        const reply = o.answer ? await o.answer(c.text) : null;
        revised = true;
        if (reply === null) return end("asked", c.text, step, c.text);
        o.store.turn("answer", "Answered Jarvis's question", { task, chars: reply.length }, "person");
        notes.push(`You asked: ${c.text} The person answered: ${reply}`);
        break;
      }
      if (c.op === "say") { o.store.turn("say", c.text, { task }, "agent"); report({ t: "say", text: c.text }); continue; }
      if (!(await settlePause())) return end("stopped", "Stopped at your word.", step);

      const injects = c.op === "click" || c.op === "type" || c.op === "press" || c.op === "scroll";
      if (injects && o.mode === "drive") { armedUntil = Number.POSITIVE_INFINITY; injected = true; }
      const requestedText = !revised ? /^type (?:the word )?([a-z]{1,32})[.!]?$/i.exec(o.task.trim())?.[1] : undefined;
      const r = await act(c, { requestedText, platform: o.platform, policy: o.policy, store: o.store, mode: o.mode, ask: async request => {
        // An approval is intentional input. Escape still interrupts at all times.
        inPrompt = true;
        try {
          const allowed = await o.ask(request);
          // Cursor drift just after a panel click is not a takeover. Clicks, keys, drag and Esc still count.
          if (allowed) settlePointerUntil = Date.now() + 1100;
          return allowed && !stop.stopped;
        } finally {
          inPrompt = false;
        }
      }, obs, task, step, index: i, executed, sleep, jarvis: o.jarvis, aim });
      if (injects && o.mode === "drive") armedUntil = Date.now() + 1000;
      report({ t: "command", step, command: describe(c), decision: r.verdict.decision, outcome: r.outcome, text: r.text });
      if (ACTING.has(c.op) || c.op === "point" || c.op === "jarvis") {
        o.store.turn("action", `${describe(c)}: ${r.outcome}`, { task, step, command: describe(c), decision: r.verdict.decision, outcome: r.outcome }, "agent");
      }
      if (o.mode === "dry") continue;
      if (r.outcome === "declined") return end("declined", `You did not allow: ${describe(c)}. Jarvis stopped.`, step);
      if (c.op === "open" && c.homepage) {
        if (r.outcome !== "done") return end(r.outcome === "refused" ? "refused" : "failed", r.text, step);
        for (let check = 0; check < 5; check++) {
          if (stop.stopped) return end("stopped", "Stopped.", step);
          const active = await o.platform.foreground();
          if (active?.app === c.app && !active.privateWindow && active.domain === c.homepage.replace(/^www\./, "")) {
            return end("finished", `Opened ${c.homepage} in ${c.app}.`, step);
          }
          await sleep(350);
        }
        return end("finished", `Sent ${c.homepage} to ${c.app}. I couldn't verify the active page.`, step);
      }
      if (r.outcome === "refused" || r.outcome === "failed") {
        notes.push(`"${describe(c)}" was ${r.outcome}: ${r.text}`);
        break;
      }
      if (r.output !== undefined) notes.push(`Output of ${c.op === "run" ? c.name : c.op}: ${r.output.slice(0, 2000)}`);
      if (ACTING.has(c.op)) {
        // Connected models must see the result before claiming success. Demo uses scripted responses.
        if (o.model.provider !== "demo") {
          notes.push("The previous action ran. Inspect the current state before declaring completion. Do not repeat the action to check it. Ask if the outcome is unclear.");
          break;
        }
        const rest = plan.commands.slice(i + 1);
        if (rest.length && rest.every((x) => x.op === "wait" || x.op === "done" || x.op === "say")) continue;
        break;
      }
    }
    if (o.mode !== "drive") return end("planned", "Plan written; nothing was run.", step);
  }
  return end("steps", `Stopped after ${maxSteps} steps without the model saying done.`, maxSteps);
}
