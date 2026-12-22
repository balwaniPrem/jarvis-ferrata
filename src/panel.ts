/**
 * What the Jarvis panel shows: what it heard (live while the person talks), its plan step by step, a question waiting
 * for an answer, an action waiting for a yes, and the result. Held by the agent, read by the panel page.
 */
export type StepState = "planned" | "would-ask" | "refused" | "done" | "failed" | "waiting" | "said";
export type PanelState = {
  seq: number;
  mode: "dry" | "drive" | "guide";
  status: "idle" | "listening" | "working" | "question" | "waiting" | "finished" | "error";
  partial: string | null;
  heard: string | null;
  task: string | null;
  steps: { text: string; state: StepState; detail?: string }[];
  question: string | null;
  result: string | null;
  /** The task finished in Dry run: offer to switch to Drive and do it. */
  plannedOnly: boolean;
  error: string | null;
  voice: string;
  /** The mode the shown task ran in (the chip shows the mode now). */
  taskMode?: "dry" | "drive" | "guide";
  /** Something waiting for the person's yes, or a pause: answered in the panel. */
  confirm: { id: string; voiceEligible?: boolean; kind: "confirm" | "pause"; title: string; action: string; reason: string; allow: string; deny: string } | null;
  /** One link offered after the result, e.g. "Did you mean your Jarvis activity?". */
  suggestion: { text: string; action: "dashboard" } | null;
  session?: boolean;
  speaking?: boolean;
};

export function emptyPanel(mode: PanelState["mode"], voice: string): PanelState {
  return { seq: 0, mode, status: "idle", partial: null, heard: null, task: null, steps: [], question: null, result: null, plannedOnly: false, error: null, voice, confirm: null, suggestion: null };
}

/** One change, numbered, so the page redraws only when something changed. */
export function bump(p: PanelState, change: Partial<PanelState>): PanelState {
  Object.assign(p, change);
  p.seq++;
  return p;
}

/** The step's state from the loop's command event. */
export function stepState(mode: PanelState["mode"], decision: string, outcome: string): StepState {
  if (decision === "deny" || outcome === "refused" || outcome === "declined") return "refused";
  if (mode === "dry") return decision === "ask" ? "would-ask" : "planned";
  if (outcome === "done" || outcome === "noop" || outcome === "skipped") return "done";
  if (outcome === "failed") return "failed";
  return "planned";
}
