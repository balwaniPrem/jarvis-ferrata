/**
 * What the Jarvis panel shows: what it heard (live while the person talks), its plan step by step, a question waiting
 * for an answer, an action waiting for a yes, and the result. Held by the agent, read by the panel page.
 */
export type StepState = "planned" | "would-ask" | "refused" | "done" | "failed" | "waiting" | "said";
/** One thing that happened, as it happened: what Jarvis looked at, what the model wrote, what was done, what came back. */
export type FeedItem = {
  id: number;
  kind: "look" | "model" | "step" | "answer";
  text: string;
  state?: StepState;
  detail?: string;
  /** A small picture of the window is kept in memory under this item's id. */
  thumb?: boolean;
  /** Still being written. */
  live?: boolean;
};

export type PanelState = {
  seq: number;
  mode: "dry" | "drive" | "guide";
  status: "idle" | "listening" | "working" | "question" | "waiting" | "finished" | "error";
  partial: string | null;
  heard: string | null;
  task: string | null;
  steps: { text: string; state: StepState; detail?: string }[];
  feed: FeedItem[];
  /** The model doing the work, by name. */
  model?: string;
  paused?: boolean;
  pinned?: boolean;
  wake?: boolean;
  question: string | null;
  result: string | null;
  /** The task finished in Dry run: offer to switch to Drive and do it. */
  plannedOnly: boolean;
  error: string | null;
  voice: string;
  /** The mode the shown task ran in (the chip shows the mode now). */
  taskMode?: "dry" | "drive" | "guide";
  /** Something waiting for the person's yes, or a pause: answered in the panel. */
  confirm: { id: string; voiceEligible?: boolean; kind: "confirm" | "pause"; title: string; action: string; reason: string; details?: string; idle?: boolean; allow: string; deny: string } | null;
  /** One link offered after the result, e.g. "Did you mean your Jarvis activity?". */
  suggestion: { text: string; action: "dashboard" } | null;
  session?: boolean;
  speaking?: boolean;
};

export function emptyPanel(mode: PanelState["mode"], voice: string): PanelState {
  return { seq: 0, mode, status: "idle", partial: null, heard: null, task: null, steps: [], feed: [], question: null, result: null, plannedOnly: false, error: null, voice, confirm: null, suggestion: null };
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

/** The activity feed, newest last, kept short. Pictures are held apart so the panel's page asks for each once. */
export class Feed {
  private next = 0;
  readonly thumbs = new Map<number, Buffer>();
  private readonly panel: PanelState;
  constructor(panel: PanelState) { this.panel = panel; }
  clear() { this.panel.feed = []; this.thumbs.clear(); }
  add(item: Omit<FeedItem, "id" | "thumb">, thumb?: Buffer): FeedItem {
    const it: FeedItem = { id: ++this.next, ...item, ...(thumb ? { thumb: true } : {}) };
    if (thumb) { this.thumbs.set(it.id, thumb); if (this.thumbs.size > 12) { const old = this.thumbs.keys().next().value!; this.thumbs.delete(old); const o = this.panel.feed.find((x) => x.id === old); if (o) delete o.thumb; } }
    this.panel.feed.push(it);
    if (this.panel.feed.length > 80) this.panel.feed.shift();
    return it;
  }
  remove(it: FeedItem) { this.panel.feed = this.panel.feed.filter((x) => x !== it); this.thumbs.delete(it.id); }
}
