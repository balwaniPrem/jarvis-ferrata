/**
 * What Jarvis keeps on this computer, append-only, one JSON line each, one file per day (local date):
 *
 *   activity/<day>.jsonl   spans of time: the application in front, the site's domain in a supported browser, idle
 *   turns/<day>.jsonl      turns in Parallax's shape: seq, at, kind, summary, detail, actor (person or agent)
 *   actions/<day>.jsonl    the action log: each action decided, executed and settled, under its idempotency key
 *
 * Never kept: what the person types, window titles, clipboard content, pictures of the screen, what a model was sent.
 * Nothing here is ever sent anywhere: there is no network code in this module or anything it calls.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "../paths.ts";

export type Span = {
  start: string;
  end: string;
  app: string;
  domain?: string | null;
  idle: boolean;
  /** A private or incognito window was in front: its site is not recorded. */
  private?: boolean;
};

export type Actor = "person" | "agent";
export type Turn = {
  seq: number;
  at: string;
  kind: string;
  summary: string;
  detail: Record<string, unknown>;
  actor: Actor;
};

export type ActionPhase = "decided" | "executed" | "settled";
export type ActionRecord = {
  key: string;
  task: string;
  step: number;
  phase: ActionPhase;
  at: string;
  /** The command, described: typed text appears only as its length. */
  command: string;
  decision?: "allow" | "ask" | "deny" | "dry";
  reason?: string;
  outcome?: "done" | "failed" | "refused" | "skipped" | "planned";
  error?: string;
};

/** The local date of a moment, YYYY-MM-DD. */
export function dayOf(d: Date | string | number): string {
  const x = new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
}

function readLines<T>(path: string): T[] {
  if (!existsSync(path)) return [];
  const out: T[] = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line) as T); } catch { /* a line cut short by a crash is skipped */ }
  }
  return out;
}

export class Store {
  readonly root: string;
  constructor(root: string = dataDir()) {
    this.root = root;
  }
  private dir(name: string) {
    const d = join(this.root, name);
    mkdirSync(d, { recursive: true, mode: 0o700 });
    return d;
  }
  private file(name: string, day: string) { return join(this.dir(name), `${day}.jsonl`); }
  private append(name: string, day: string, obj: unknown) {
    appendFileSync(this.file(name, day), JSON.stringify(obj) + "\n", { mode: 0o600 });
  }

  appendSpan(s: Span) {
    // Only these fields, whatever the caller passed.
    const clean: Span = { start: s.start, end: s.end, app: String(s.app).slice(0, 120), idle: !!s.idle };
    if (s.domain) clean.domain = String(s.domain).slice(0, 253);
    if (s.private) clean.private = true;
    this.append("activity", dayOf(s.start), clean);
  }
  spans(day: string): Span[] { return readLines<Span>(this.file("activity", day)); }

  private nextSeq(): number {
    const p = join(this.dir("turns"), "seq");
    let n = 0;
    try { n = Number(readFileSync(p, "utf8").trim()) || 0; } catch { n = 0; }
    n += 1;
    writeFileSync(p, String(n), { mode: 0o600 });
    return n;
  }

  turn(kind: string, summary: string, detail: Record<string, unknown>, actor: Actor, at: Date = new Date()): Turn {
    const t: Turn = { seq: this.nextSeq(), at: at.toISOString(), kind, summary: summary.slice(0, 300), detail, actor };
    this.append("turns", dayOf(at), t);
    return t;
  }
  turns(day: string): Turn[] { return readLines<Turn>(this.file("turns", day)); }

  action(r: ActionRecord) { this.append("actions", dayOf(r.at), r); }
  actions(day: string): ActionRecord[] { return readLines<ActionRecord>(this.file("actions", day)); }
  /** Keys of actions already executed today or yesterday, so a re-run never acts twice. */
  executedKeys(now: Date = new Date()): Set<string> {
    const keys = new Set<string>();
    for (const day of [dayOf(now.getTime() - 86_400_000), dayOf(now)]) {
      for (const a of this.actions(day)) if (a.phase === "executed" || (a.phase === "settled" && a.outcome === "done")) keys.add(a.key);
    }
    return keys;
  }

  days(): string[] {
    const set = new Set<string>();
    for (const name of ["activity", "turns"]) {
      const d = join(this.root, name);
      if (!existsSync(d)) continue;
      for (const f of readdirSync(d)) if (/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)) set.add(f.slice(0, 10));
    }
    return [...set].sort();
  }
}
