/**
 * The demo model: no key, no network, the same answer every time. It reads the task as simple steps ("open
 * TextEdit, then type "hello", then press cmd+s") and answers one step a turn in the command language, finding
 * elements by their labels. It exists so Jarvis can be tried, and tested, without any provider.
 */
import type { ChatRequest, Model } from "./types.ts";

type Step = { kind: "open" | "type" | "press" | "click" | "scroll" | "point" | "run" | "wait" | "unknown"; arg: string };

const unquote = (s: string) => s.trim().replace(/^["“']|["”']$/g, "");

export function splitSteps(task: string): Step[] {
  const parts = task.split(/\s*(?:,\s*(?:and\s+)?then\s+|,\s*and\s+|\s+and\s+then\s+|\s+then\s+|;\s*|,\s+(?=(?:open|type|press|click|scroll|point|show|run|wait)\b))/i).map((s) => s.trim()).filter(Boolean);
  return parts.map((p): Step => {
    let m: RegExpMatchArray | null;
    if ((m = p.match(/^(?:open|launch|start)\s+(.+)$/i))) return { kind: "open", arg: unquote(m[1]!) };
    if ((m = p.match(/^(?:type|write|enter)\s+(.+)$/i))) return { kind: "type", arg: unquote(m[1]!) };
    if ((m = p.match(/^(?:press|hit)\s+(.+)$/i))) return { kind: "press", arg: m[1]!.trim().toLowerCase() };
    if ((m = p.match(/^click\s+(?:on\s+)?(?:the\s+)?(.+?)(?:\s+button)?$/i))) return { kind: "click", arg: unquote(m[1]!) };
    if ((m = p.match(/^scroll\s+(up|down|left|right)/i))) return { kind: "scroll", arg: m[1]!.toLowerCase() };
    if ((m = p.match(/^(?:point\s+(?:to|at)|show\s+me|where\s+is)\s+(?:the\s+)?(.+?)\??$/i))) return { kind: "point", arg: unquote(m[1]!) };
    if ((m = p.match(/^run\s+([a-z0-9-]+)/i))) return { kind: "run", arg: m[1]!.toLowerCase() };
    if (/^wait\b/i.test(p)) return { kind: "wait", arg: "1" };
    return { kind: "unknown", arg: p };
  });
}

export type SeenElement = { id: number; role: string; label: string };

export function readObservation(text: string): { task: string; mode: string; elements: SeenElement[] } {
  const task = /^Task: (.*)$/m.exec(text)?.[1] ?? "";
  const mode = /^Mode: (\w+)/m.exec(text)?.[1] ?? "drive";
  const elements: SeenElement[] = [];
  for (const m of text.matchAll(/^#(\d+) (\S+) "((?:[^"\\]|\\.)*)"/gm)) elements.push({ id: Number(m[1]), role: m[2]!, label: JSON.parse(`"${m[3]}"`) });
  return { task, mode, elements };
}

export function findElement(elements: SeenElement[], label: string): SeenElement | null {
  const l = label.toLowerCase();
  return elements.find((e) => e.label.toLowerCase() === l) ?? elements.find((e) => e.label.toLowerCase().includes(l)) ?? null;
}

export function demoAnswer(req: ChatRequest): string {
  const lastUser = [...req.messages].reverse().find((m) => m.role === "user");
  const text = lastUser?.parts.filter((p) => p.type === "text").map((p) => (p as { text: string }).text).join("\n") ?? "";
  const seen = readObservation(text);
  const { mode, elements } = seen;
  let task = seen.task;
  let turn = req.messages.filter((m) => m.role === "assistant").length;
  // The person answered a question earlier in this conversation: that answer is now the task.
  for (let i = 0; i < req.messages.length; i++) {
    const m = req.messages[i]!;
    const said = m.role === "user" ? m.parts.map((p) => (p.type === "text" ? p.text : "")).join("\n") : "";
    const ans = /The person answered: (.+)$/m.exec(said);
    if (ans) { task = ans[1]!.trim(); turn -= req.messages.slice(0, i).filter((x) => x.role === "assistant").length; }
  }
  const steps = splitSteps(task);
  // The demo model decides like any model: a request with no task in it gets a question; Jarvis's own words get Jarvis's commands.
  if (!task.trim() || /^(?:ok(?:ay)?|let'?s go|go|go ahead|start|hi|hello|hey|do it|help|ready)[.!?]*$/i.test(task.trim())) return turn === 0 ? `ask "What should I do? For example: open Finder"` : `done "Nothing to do yet."`;
  if (/^(?:show|open|see)?\s*(?:me\s+)?(?:my\s+)?(?:jarvis\s+)?activity(?:\s+dashboard)?[.!?]*$/i.test(task.trim())) return turn === 0 ? "jarvis activity" : `done "Opened your Jarvis activity."`;
  if (/^(?:open\s+)?(?:jarvis\s+)?settings[.!?]*$/i.test(task.trim())) return turn === 0 ? "jarvis settings" : `done "Opened Jarvis's settings."`;
  if (turn >= steps.length) return `done ${JSON.stringify(`Finished: ${task}`)}`;
  const step = steps[turn]!;
  const last = turn === steps.length - 1;
  const finish = last ? `\ndone ${JSON.stringify(`Finished: ${task}`)}` : "";
  if (mode === "dry") {
    // A dry run is the whole plan at once; a step whose element is not on screen yet is said, not guessed.
    const lines = steps.map((st) => stepLine(st, elements) ?? `say ${JSON.stringify(`Then ${st.kind} "${st.arg}", once it is on the screen.`)}`);
    return [...lines, `done ${JSON.stringify(`Planned: ${task}`)}`].join("\n");
  }
  if (mode === "guide") {
    if (step.kind === "click" || step.kind === "point") {
      const el = findElement(elements, step.arg);
      return el ? `point #${el.id} ${JSON.stringify(`This is "${el.label}".`)}${finish}` : `say ${JSON.stringify(`I cannot see "${step.arg}" on this screen.`)}${finish}`;
    }
    return `say ${JSON.stringify(`Next you would ${step.kind} ${step.arg}.`)}${finish}`;
  }
  return stepLine(step, elements) ?? (step.kind === "click" || step.kind === "point"
    ? `ask ${JSON.stringify(`I cannot see "${step.arg}" on this screen. Where is it?`)}`
    : `ask ${JSON.stringify(`The demo model understands simple steps (open, type, press, click, scroll, point, run, wait). It did not understand "${step.arg}". Connect your own model for anything more.`)}`);
}

/** One step as a command, or null when it cannot be written (an element not on screen, a step not understood). */
function stepLine(step: Step, elements: SeenElement[]): string | null {
  switch (step.kind) {
    case "open": return `open ${JSON.stringify(step.arg)}`;
    case "type": return `type ${JSON.stringify(step.arg)}`;
    case "press": return `press ${step.arg.replace(/\s+/g, "")}`;
    case "scroll": return `scroll ${step.arg} 5`;
    case "run": return `run ${step.arg}`;
    case "wait": return "wait 1";
    case "click":
    case "point": {
      const el = findElement(elements, step.arg);
      if (!el) return null;
      return step.kind === "click" ? `click #${el.id}` : `point #${el.id} ${JSON.stringify(el.label)}`;
    }
    default: return null;
  }
}

export class Demo implements Model {
  readonly provider = "demo" as const;
  readonly model = "demo";
  readonly host = null;
  async complete(req: ChatRequest): Promise<string> { return demoAnswer(req); }
}
