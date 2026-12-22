/**
 * What a day looked like, from the spans and turns on this computer: active and idle time, time by application and
 * by site, focus sessions, app switches per hour, the timeline, the time Jarvis worked for the person, and a summary
 * in plain words. Pure functions: the same record always gives the same report.
 */
import { dayOf, type Span, type Store, type Turn } from "./store.ts";

/** A focus session is unbroken time in one application, at least this long. */
export const FOCUS_MIN_SECONDS = 10 * 60;
/** Interruptions shorter than this (a glance at another app) do not break a focus session. */
export const FOCUS_GRACE_SECONDS = 60;

export type AgentTask = {
  task: string; text: string; mode: string; provider: string; start: string; end: string | null; seconds: number;
  status: string; personTurns: number; agentTurns: number; actions: number; summary: string;
};

export type DayReport = {
  date: string;
  activeSeconds: number;
  idleSeconds: number;
  firstAt: string | null;
  lastAt: string | null;
  byApp: { app: string; seconds: number }[];
  bySite: { domain: string; seconds: number }[];
  focus: { app: string; start: string; end: string; seconds: number }[];
  switches: number;
  switchesByHour: { hour: number; switches: number; activeSeconds: number }[];
  switchesPerActiveHour: number;
  timeline: { start: string; end: string; app: string; idle: boolean }[];
  agent: { seconds: number; tasks: AgentTask[] };
};

const secs = (s: { start: string; end: string }) => Math.max(0, (Date.parse(s.end) - Date.parse(s.start)) / 1000);

/** Spans sorted, and joined where the same thing continues (the watcher writes a span at least once a minute). */
export function merge(spans: readonly Span[]): Span[] {
  const sorted = [...spans].sort((a, b) => a.start.localeCompare(b.start));
  const out: Span[] = [];
  for (const s of sorted) {
    const last = out.at(-1);
    if (last && last.app === s.app && last.idle === s.idle && (last.domain ?? null) === (s.domain ?? null) && Date.parse(s.start) - Date.parse(last.end) <= 2000) {
      if (s.end > last.end) last.end = s.end;
    } else out.push({ ...s });
  }
  return out;
}

export function focusSessions(spans: readonly Span[]): DayReport["focus"] {
  const active = merge(spans).filter((s) => !s.idle);
  const sessions: DayReport["focus"] = [];
  let cur: { app: string; start: string; end: string; seconds: number } | null = null;
  for (let i = 0; i < active.length; i++) {
    const s = active[i]!;
    if (cur && s.app === cur.app && Date.parse(s.start) - Date.parse(cur.end) <= FOCUS_GRACE_SECONDS * 1000) {
      cur.end = s.end; cur.seconds += secs(s); continue;
    }
    if (cur && s.app !== cur.app && secs(s) < FOCUS_GRACE_SECONDS) {
      // A short look elsewhere: if the next span returns to the same app, the session goes on.
      const next = active[i + 1];
      if (next && next.app === cur.app && Date.parse(next.start) - Date.parse(s.end) <= 2000) continue;
    }
    if (cur && cur.seconds >= FOCUS_MIN_SECONDS) sessions.push(cur);
    cur = { app: s.app, start: s.start, end: s.end, seconds: secs(s) };
  }
  if (cur && cur.seconds >= FOCUS_MIN_SECONDS) sessions.push(cur);
  return sessions.map((x) => ({ ...x, seconds: Math.round(x.seconds) }));
}

export function agentTasks(turns: readonly Turn[]): AgentTask[] {
  const tasks = new Map<string, AgentTask>();
  for (const t of [...turns].sort((a, b) => a.seq - b.seq)) {
    const id = typeof t.detail?.task === "string" ? t.detail.task : null;
    if (!id) continue;
    if (t.kind === "task") {
      tasks.set(id, { task: id, text: String(t.detail.text ?? t.summary), mode: String(t.detail.mode ?? ""), provider: String(t.detail.provider ?? ""), start: t.at, end: null, seconds: 0, status: "running", personTurns: 1, agentTurns: 0, actions: 0, summary: "" });
      continue;
    }
    const k = tasks.get(id);
    if (!k) continue;
    if (t.actor === "person") k.personTurns++; else k.agentTurns++;
    if (t.kind === "action" && t.detail.outcome === "done") k.actions++;
    if (t.kind === "task.end") {
      k.end = t.at;
      k.seconds = Math.round(Math.max(0, (Date.parse(t.at) - Date.parse(k.start)) / 1000));
      k.status = String(t.detail.status ?? "finished");
      k.summary = t.summary;
    }
  }
  return [...tasks.values()];
}

export function dayReport(date: string, spans: readonly Span[], turns: readonly Turn[]): DayReport {
  const merged = merge(spans);
  let active = 0, idle = 0;
  const byApp = new Map<string, number>(), bySite = new Map<string, number>();
  const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, switches: 0, activeSeconds: 0 }));
  let switches = 0;
  let prevApp: string | null = null;
  for (const s of merged) {
    const n = secs(s);
    if (s.idle) { idle += n; continue; }
    active += n;
    byApp.set(s.app, (byApp.get(s.app) ?? 0) + n);
    if (s.domain) bySite.set(s.domain, (bySite.get(s.domain) ?? 0) + n);
    // Active seconds by the hour they fall in.
    let t = Date.parse(s.start);
    const end = Date.parse(s.end);
    while (t < end) {
      const d = new Date(t);
      const next = new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + 1).getTime();
      hours[d.getHours()]!.activeSeconds += (Math.min(next, end) - t) / 1000;
      t = next;
    }
    if (prevApp !== null && s.app !== prevApp) { switches++; hours[new Date(s.start).getHours()]!.switches++; }
    prevApp = s.app;
  }
  const activeHours = active / 3600;
  const sorted = <K extends string>(m: Map<string, number>, key: K) => [...m.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ [key]: k, seconds: Math.round(v) }) as { [P in K]: string } & { seconds: number });
  const tasks = agentTasks(turns);
  return {
    date,
    activeSeconds: Math.round(active),
    idleSeconds: Math.round(idle),
    firstAt: merged[0]?.start ?? null,
    lastAt: merged.at(-1)?.end ?? null,
    byApp: sorted(byApp, "app"),
    bySite: sorted(bySite, "domain"),
    focus: focusSessions(spans),
    switches,
    switchesByHour: hours.map((h) => ({ ...h, activeSeconds: Math.round(h.activeSeconds) })),
    switchesPerActiveHour: activeHours >= 0.05 ? Math.round((switches / activeHours) * 10) / 10 : 0,
    timeline: merged.map((s) => ({ start: s.start, end: s.end, app: s.app, idle: s.idle })),
    // Time Jarvis worked for the person: tasks it ran (Drive or Guide). Dry runs are listed but plan only.
    agent: { seconds: tasks.filter((t) => t.mode !== "dry").reduce((n, t) => n + t.seconds, 0), tasks },
  };
}

export function reportFor(store: Store, date: string): DayReport {
  return dayReport(date, store.spans(date), store.turns(date));
}

export function weekReport(store: Store, endDate: string): { date: string; activeSeconds: number; idleSeconds: number; agentSeconds: number }[] {
  const end = new Date(`${endDate}T12:00:00`);
  const out = [];
  for (let i = 6; i >= 0; i--) {
    const d = dayOf(end.getTime() - i * 86_400_000);
    const r = reportFor(store, d);
    out.push({ date: d, activeSeconds: r.activeSeconds, idleSeconds: r.idleSeconds, agentSeconds: r.agent.seconds });
  }
  return out;
}

export function duration(seconds: number): string {
  const s = Math.round(seconds);
  if (s < 60) return `${s} s`;
  const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

const clock = (iso: string) => { const d = new Date(iso); return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`; };

/** The day in plain words. */
export function summary(r: DayReport): string[] {
  if (!r.activeSeconds && !r.idleSeconds && !r.agent.tasks.length) return [`Nothing was recorded on ${r.date}. Activity is recorded while Jarvis is watching (the menu bar icon, or "jarvis watch").`];
  const lines: string[] = [];
  lines.push(`You were active for ${duration(r.activeSeconds)} and idle for ${duration(r.idleSeconds)}${r.firstAt ? `, between ${clock(r.firstAt)} and ${clock(r.lastAt!)}` : ""}.`);
  const top = r.byApp.slice(0, 3);
  if (top.length) {
    const parts = top.map((a) => `${a.app} (${duration(a.seconds)})`);
    lines.push(`Most of your time went to ${parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0]}.`);
  }
  if (r.bySite.length) lines.push(`The site you spent most time on was ${r.bySite[0]!.domain} (${duration(r.bySite[0]!.seconds)}).`);
  if (r.focus.length) {
    const best = [...r.focus].sort((a, b) => b.seconds - a.seconds)[0]!;
    lines.push(`You had ${r.focus.length} focus session${r.focus.length === 1 ? "" : "s"} of ten minutes or more. The longest was ${duration(best.seconds)} in ${best.app}, from ${clock(best.start)} to ${clock(best.end)}.`);
  } else if (r.activeSeconds > 0) {
    lines.push("You had no unbroken stretch of ten minutes or more in one application.");
  }
  if (r.switches) lines.push(`You switched applications ${r.switches} time${r.switches === 1 ? "" : "s"}, about ${r.switchesPerActiveHour} an active hour.`);
  const t = r.agent.tasks.filter((x) => x.mode !== "dry");
  const dry = r.agent.tasks.length - t.length;
  const acts = t.reduce((n, x) => n + x.actions, 0);
  if (t.length) lines.push(`Jarvis worked for you for ${duration(r.agent.seconds)} across ${t.length} task${t.length === 1 ? "" : "s"}, with ${acts} action${acts === 1 ? "" : "s"} carried out.`);
  if (dry) lines.push(`Jarvis also planned ${dry} task${dry === 1 ? "" : "s"} as a dry run, acting on nothing.`);
  return lines;
}
