/**
 * The model's answer while it is still being written: what to show in the panel, and what can already be said aloud.
 *
 * The answer is command lines. `note`, `say`, `ask` and `done` carry words for the person; the rest are steps, shown by
 * the panel when they run. Only words from `say` and `ask`, and `done` when nothing acts before it in the same answer,
 * are spoken early: an answer that acts first has not seen the result yet, so its "done" is not to be believed.
 */
import { ACTING, parseLine } from "./commands.ts";

/** The words inside a quoted string that may not have ended yet. */
export function openString(raw: string): { text: string; closed: boolean } {
  const s = raw.trimStart();
  if (!s.startsWith('"')) return { text: s, closed: false };
  let out = "";
  for (let i = 1; i < s.length; i++) {
    const ch = s[i]!;
    if (ch === '"') return { text: out, closed: true };
    if (ch !== "\\") { out += ch; continue; }
    const n = s[++i];
    if (n === undefined) break;
    if (n === "u") { const h = s.slice(i + 1, i + 5); if (h.length < 4) break; out += String.fromCharCode(parseInt(h, 16)); i += 4; }
    else out += n === "n" ? "\n" : n === "t" ? "\t" : n === "r" ? "" : n;
  }
  return { text: out, closed: false };
}

/** The words for the person in an answer so far, for the panel. */
export function readable(answer: string): string {
  const out: string[] = [];
  for (const raw of answer.split(/\r?\n/)) {
    const m = /^\s*[`>*\-\s]*(note|say|ask|done)\s+(.*)$/i.exec(raw);
    if (m) { const t = openString(m[2]!).text.trim(); if (t) out.push(t); }
  }
  return out.join("\n");
}

/** Whole sentences at the start of `text`, and how long they are. The last, unfinished one waits. */
export function sentences(text: string): number {
  let end = 0;
  // Not after a single letter or a number ("e.g.", "3."), and only when more follows.
  for (const m of text.matchAll(/[.!?](?=["')\]]?\s)/g)) { const before = /(\S+)$/.exec(text.slice(0, m.index))?.[1] ?? ""; if (before.length > 2 || !/^[a-z]$|^\d+$|\./i.test(before)) end = m.index + 1; }
  return end;
}

/** Hands out what can be spoken as an answer is written, each word once. */
export class SpeechReader {
  private answer = "";
  private readonly said = new Map<number, number>();
  /** The text already handed out, by line, so the finished line adds only what is left. */
  private lines: { op: string; text: string; closed: boolean }[] = [];

  push(piece: string): string[] {
    this.answer += piece;
    this.read();
    const out: string[] = [];
    this.lines.forEach((l, i) => {
      const from = this.said.get(i) ?? 0;
      const to = l.closed ? l.text.length : sentences(l.text);
      if (to > from) { const t = l.text.slice(from, to).trim(); this.said.set(i, to); if (t) out.push(t); }
    });
    return out;
  }

  /** What is left to say of a line that has now been read whole. */
  rest(text: string): string {
    const i = this.lines.findIndex((l, k) => !this.taken.has(k) && (text.startsWith(l.text) || l.text.startsWith(text)) && l.text.length > 0);
    if (i < 0) return text;
    this.taken.add(i);
    return text.slice(this.said.get(i) ?? 0).trim();
  }
  private readonly taken = new Set<number>();

  private read() {
    const raw = this.answer.split(/\r?\n/);
    this.lines = [];
    let acted = false;
    for (let i = 0; i < raw.length; i++) {
      const m = /^\s*(say|ask|done)\s+(.*)$/i.exec(raw[i]!);
      const whole = i < raw.length - 1;
      if (!m) { const c = whole ? parseLine(raw[i]!) : null; if (c && !("why" in c) && ACTING.has(c.op)) acted = true; continue; }
      const op = m[1]!.toLowerCase();
      if (op === "done" && acted) continue;
      const s = openString(m[2]!);
      this.lines.push({ op, text: s.text, closed: s.closed || whole });
      if (op !== "say") break;
    }
  }
}
