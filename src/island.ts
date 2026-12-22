/** What the island at the top of the screen shows: one glance at the same state the activity panel shows in full. */
import type { PanelState } from "./panel.ts";

export type Island = { kind: "idle" | "listening" | "speaking" | "thinking" | "working" | "paused" | "needs" | "done"; ear: boolean; line: string; steps: number; title?: string; approve?: string; deny?: string; confirmId?: string };

export type Glance = {
  panel: Pick<PanelState, "confirm" | "question" | "partial" | "status">;
  working: boolean;
  paused: boolean;
  session: boolean;
  speaking: boolean;
  /** Listening for "Jarvis". */
  ear: boolean;
  /** Called by name, or the talk key is held: the next words are for Jarvis. */
  called: boolean;
  /** What it is doing, in a few words. */
  line: string;
  steps: number;
  justDone: boolean;
};

const short = (t: string) => { const one = t.replace(/\s+/g, " ").trim(); return one.length > 90 ? `${one.slice(0, 89)}\u2026` : one; };

export function islandFor(g: Glance): Island {
  const base = { ear: g.ear, line: "", steps: g.steps };
  const c = g.panel.confirm;
  if (c) return { ...base, kind: "needs", title: short(c.title), line: short(c.action || c.reason), approve: c.allow, deny: c.deny, confirmId: c.id };
  if (g.panel.question) return { ...base, kind: "needs", title: "Jarvis asks", line: short(g.panel.question) };
  if (g.called || g.panel.partial || (g.panel.status === "listening" && !g.working)) return { ...base, kind: "listening" };
  if (g.working && g.paused) return { ...base, kind: "paused" };
  if (g.working) return g.line ? { ...base, kind: "working", line: short(g.line) } : { ...base, kind: "thinking" };
  if (g.speaking) return { ...base, kind: "speaking" };
  if (g.justDone) return { ...base, kind: "done" };
  return { ...base, kind: g.session ? "listening" : "idle" };
}
