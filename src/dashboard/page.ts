/** The dashboard page, drawn on the server from the day's report. No script is needed to read it. */
import { duration, summary, type DayReport } from "../activity/report.ts";
import { BUSINESS_LINE, BUSINESS_URL, baseCss, esc, fontFaces, mark } from "../ui/theme.ts";

const clock = (iso: string) => { const d = new Date(iso); return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`; };
const minutesOfDay = (iso: string) => { const d = new Date(iso); return d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60; };

function bars(rows: { name: string; seconds: number }[], empty: string): string {
  if (!rows.length) return `<p class="muted">${esc(empty)}</p>`;
  const max = Math.max(...rows.map((r) => r.seconds), 1);
  return `<div class="bars">${rows.slice(0, 10).map((r) => `<div class="bar-row"><span class="bar-name">${esc(r.name)}</span><span class="bar-track"><span class="bar-fill" style="width:${((r.seconds / max) * 100).toFixed(1)}%"></span></span><span class="num bar-val">${esc(duration(r.seconds))}</span></div>`).join("")}</div>`;
}

function timeline(r: DayReport): string {
  const W = 1000, H = 64;
  const x = (iso: string) => (minutesOfDay(iso) / 1440) * W;
  const spans = r.timeline.map((s) => {
    const x0 = x(s.start), x1 = Math.max(x(s.end), x0 + 0.6);
    return `<rect x="${x0.toFixed(2)}" y="${s.idle ? 14 : 8}" width="${(x1 - x0).toFixed(2)}" height="${s.idle ? 16 : 28}" fill="${s.idle ? "var(--line)" : "var(--ink)"}"><title>${esc(`${clock(s.start)} to ${clock(s.end)}: ${s.idle ? "idle" : s.app}`)}</title></rect>`;
  }).join("");
  const agent = r.agent.tasks.filter((t) => t.end).map((t) => {
    const x0 = x(t.start), x1 = Math.max(x(t.end!), x0 + 2);
    return `<rect x="${x0.toFixed(2)}" y="44" width="${(x1 - x0).toFixed(2)}" height="10" fill="var(--steel)"><title>${esc(`Jarvis: ${t.text}`)}</title></rect>`;
  }).join("");
  const ticks = Array.from({ length: 25 }, (_, h) => `<line x1="${(h / 24) * W}" x2="${(h / 24) * W}" y1="0" y2="${H - 4}" stroke="var(--line-2)" stroke-width="1"/>`).join("");
  const labels = [0, 3, 6, 9, 12, 15, 18, 21, 24].map((h) => `<span style="left:${(h / 24) * 100}%">${h === 24 ? "" : `${String(h).padStart(2, "0")}:00`}</span>`).join("");
  return `<div class="timeline"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Timeline of the day">${ticks}<line x1="0" x2="${W}" y1="36" y2="36" stroke="var(--line)"/>${spans}${agent}</svg><div class="tl-labels num">${labels}</div>
  <div class="legend"><span><i style="background:var(--ink)"></i>Active</span><span><i style="background:var(--line)"></i>Idle</span><span><i style="background:var(--steel)"></i>Jarvis working</span></div></div>`;
}

function switches(r: DayReport): string {
  const hours = r.switchesByHour.filter((h) => h.activeSeconds > 0 || h.switches > 0);
  if (!hours.length) return `<p class="muted">No app switches recorded.</p>`;
  const max = Math.max(...hours.map((h) => h.switches), 1);
  return `<div class="cols">${hours.map((h) => `<div class="col"><span class="num col-v">${h.switches}</span><span class="col-track"><span class="col-fill" style="height:${((h.switches / max) * 100).toFixed(1)}%"></span></span><span class="num col-l">${String(h.hour).padStart(2, "0")}</span></div>`).join("")}</div>`;
}

function week(days: { date: string; activeSeconds: number; idleSeconds: number; agentSeconds: number }[], current: string): string {
  const max = Math.max(...days.map((d) => d.activeSeconds + d.idleSeconds), 1);
  const name = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("en-US", { weekday: "short" });
  return `<div class="cols week">${days.map((d) => `<a class="col${d.date === current ? " on" : ""}" href="/?date=${d.date}"><span class="num col-v">${d.activeSeconds ? duration(d.activeSeconds) : ""}</span><span class="col-track"><span class="col-fill idle" style="height:${(((d.activeSeconds + d.idleSeconds) / max) * 100).toFixed(1)}%"></span><span class="col-fill" style="height:${((d.activeSeconds / max) * 100).toFixed(1)}%"></span></span><span class="num col-l">${name(d.date)}</span></a>`).join("")}</div>`;
}

const statusChip = (s: string) => {
  const cls = s === "finished" ? "pos" : s === "declined" || s === "failed" || s === "refused" || s === "stopped" ? "neg" : s === "asked" || s === "planned" || s === "running" ? "warn" : "";
  return `<span class="chip ${cls}">${esc(s)}</span>`;
};

export function dashboardPage(r: DayReport, wk: { date: string; activeSeconds: number; idleSeconds: number; agentSeconds: number }[], opts: { today: string; prev: string; next: string | null; live: boolean; watching: boolean }): string {
  const best = [...r.focus].sort((a, b) => b.seconds - a.seconds)[0];
  const lines = summary(r);
  const date = new Date(`${r.date}T12:00:00`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" });
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="/favicon.svg" type="image/svg+xml">
<title>Jarvis activity</title>${opts.live ? `<meta http-equiv="refresh" content="60">` : ""}
<style>${fontFaces(false)}${baseCss()}
.nav{position:sticky;top:12px;z-index:2;display:flex;align-items:center;gap:12px;margin:12px auto 0;max-width:1120px;padding:0 16px}
.pill{display:flex;align-items:center;gap:10px;background:rgba(255,255,255,.86);backdrop-filter:blur(8px);border:1px solid var(--line);border-radius:999px;padding:6px 14px}
.pill a{text-decoration:none;font-weight:600;font-size:13px;padding:4px 10px;border-radius:999px}
.pill a.on{background:var(--ink);color:var(--surface)}
.brand{font-family:var(--display);font-weight:800;letter-spacing:-0.02em}
main{max-width:1120px;margin:0 auto;padding:40px 16px 80px;display:flex;flex-direction:column;gap:44px}
.head{display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:16px}
.head h1{font-size:clamp(32px,5vw,48px)}
.kpis{grid-template-columns:repeat(5,1fr)}
@media(max-width:860px){.kpis{grid-template-columns:repeat(2,1fr)}}
.kpi .v{font-family:var(--display);font-weight:800;font-size:28px;letter-spacing:-0.02em;font-variant-numeric:tabular-nums;margin-top:6px}
.kpi .s{font-size:13px;color:var(--steel);margin-top:2px}
.summary{background:var(--surface);border:1px solid var(--line);padding:24px 26px;display:flex;flex-direction:column;gap:8px;font-size:16px}
section{display:flex;flex-direction:column;gap:14px}
section h2{font-size:22px}
.two{display:grid;grid-template-columns:1fr 1fr;gap:1px;background:var(--line);border:1px solid var(--line)}
@media(max-width:860px){.two{grid-template-columns:1fr}}
.panel{background:var(--surface);padding:22px 24px;display:flex;flex-direction:column;gap:14px}
.bars{display:flex;flex-direction:column;gap:8px}
.bar-row{display:grid;grid-template-columns:minmax(90px,180px) 1fr 84px;gap:12px;align-items:center;font-size:14px}
.bar-name{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bar-track{height:10px;background:var(--line-2);display:block}
.bar-fill{height:10px;background:var(--ink);display:block}
.bar-val{text-align:right;font-size:13px;color:var(--slate)}
.timeline{background:var(--surface);border:1px solid var(--line);padding:18px 20px}
.timeline svg{width:100%;height:64px;display:block}
.tl-labels{position:relative;height:18px;font-size:11px;color:var(--steel)}
.tl-labels span{position:absolute;transform:translateX(-50%)}
.tl-labels span:first-child{transform:none}
.legend{display:flex;gap:18px;font-size:12px;color:var(--steel);margin-top:8px}
.legend i{display:inline-block;width:10px;height:10px;margin-right:6px;vertical-align:-1px}
.cols{display:flex;gap:6px;align-items:flex-end;height:150px}
.col{flex:1;display:flex;flex-direction:column;align-items:center;gap:4px;height:100%;text-decoration:none;color:inherit;min-width:0}
.col-track{flex:1;width:100%;max-width:38px;background:var(--line-2);position:relative;display:block}
.col-fill{position:absolute;bottom:0;left:0;right:0;background:var(--ink);display:block}
.col-fill.idle{background:var(--line)}
.col-v{font-size:11px;color:var(--slate);min-height:15px;white-space:nowrap}
.col-l{font-size:11px;color:var(--steel)}
.week .col.on .col-l{color:var(--ink);font-weight:500}
table{width:100%;border-collapse:collapse;background:var(--surface);border:1px solid var(--line);font-size:14px}
th{font-family:var(--mono);font-size:11px;letter-spacing:.12em;text-transform:uppercase;color:var(--steel);font-weight:400;text-align:left;padding:10px 14px;border-bottom:1px solid var(--line)}
td{padding:10px 14px;border-bottom:1px solid var(--line-2);vertical-align:top}
td.num,th.num{text-align:right}
.business{border:1px solid var(--line);background:var(--surface);padding:24px 26px;display:flex;flex-wrap:wrap;gap:16px;align-items:center;justify-content:space-between}
.business p{max-width:620px;color:var(--slate)}
footer{display:flex;flex-wrap:wrap;gap:10px;align-items:center}
</style></head><body>
<nav class="nav"><div class="pill">${mark(20)}<span class="brand">Jarvis</span><span class="label" style="margin-left:4px">by Ferrata Labs</span></div>
<div class="pill" style="margin-left:auto"><a href="/?date=${opts.prev}">Previous day</a><a class="${r.date === opts.today ? "on" : ""}" href="/">Today</a>${opts.next ? `<a href="/?date=${opts.next}">Next day</a>` : ""}</div></nav>
<main>
<div class="head"><div><p class="label">Your activity</p><h1>${esc(date)}</h1></div>
<div style="display:flex;gap:8px;flex-wrap:wrap"><span class="chip ${opts.watching ? "pos" : ""}">${opts.watching ? "Watching" : "Not watching"}</span><span class="chip">On this computer only</span></div></div>

<div class="grid kpis">
<div class="cell kpi"><p class="label">Active</p><p class="v">${esc(duration(r.activeSeconds))}</p><p class="s">Idle ${esc(duration(r.idleSeconds))}</p></div>
<div class="cell kpi"><p class="label">Longest focus</p><p class="v">${best ? esc(duration(best.seconds)) : "None"}</p><p class="s">${best ? esc(best.app) : "10 minutes or more in one app"}</p></div>
<div class="cell kpi"><p class="label">Focus sessions</p><p class="v num">${r.focus.length}</p><p class="s">10 minutes or more</p></div>
<div class="cell kpi"><p class="label">App switches</p><p class="v num">${r.switchesPerActiveHour}</p><p class="s">an active hour, ${r.switches} in all</p></div>
<div class="cell kpi"><p class="label">Jarvis worked</p><p class="v">${esc(duration(r.agent.seconds))}</p><p class="s">${r.agent.tasks.filter((t) => t.mode !== "dry").length} run, ${r.agent.tasks.filter((t) => t.mode === "dry").length} dry run</p></div>
</div>

<div class="summary"><p class="label">The day in plain words</p>${lines.map((l) => `<p>${esc(l)}</p>`).join("")}</div>

<section><h2>Timeline</h2>${timeline(r)}</section>

<div class="two">
<div class="panel"><h2 style="font-size:20px">Time by app</h2>${bars(r.byApp.map((a) => ({ name: a.app, seconds: a.seconds })), "No active time yet.")}</div>
<div class="panel"><h2 style="font-size:20px">Time by site</h2>${bars(r.bySite.map((s) => ({ name: s.domain, seconds: s.seconds })), "No sites recorded. Sites are read in supported browsers, domain only, never in a private window.")}</div>
</div>

<div class="two">
<div class="panel"><h2 style="font-size:20px">App switches by hour</h2>${switches(r)}</div>
<div class="panel"><h2 style="font-size:20px">This week</h2>${week(wk, r.date)}</div>
</div>

<section><h2>Focus sessions</h2>${r.focus.length ? `<table><thead><tr><th>App</th><th>From</th><th>To</th><th class="num">Length</th></tr></thead><tbody>${r.focus.map((f) => `<tr><td>${esc(f.app)}</td><td class="num" style="text-align:left">${clock(f.start)}</td><td class="num" style="text-align:left">${clock(f.end)}</td><td class="num">${esc(duration(f.seconds))}</td></tr>`).join("")}</tbody></table>` : `<p class="muted">No unbroken stretch of ten minutes or more in one app.</p>`}</section>

<section><h2>What Jarvis did for you</h2>${r.agent.tasks.length ? `<table><thead><tr><th>Task</th><th>Mode</th><th>Result</th><th class="num">Your turns</th><th class="num">Jarvis turns</th><th class="num">Actions</th><th class="num">Time</th></tr></thead><tbody>${r.agent.tasks.map((t) => `<tr><td>${esc(t.text)}<br><span class="muted" style="font-size:12px">${clock(t.start)} · ${esc(t.provider)}</span></td><td><span class="chip">${esc(t.mode === "dry" ? "dry run" : t.mode)}</span></td><td>${statusChip(t.status)}</td><td class="num">${t.personTurns}</td><td class="num">${t.agentTurns}</td><td class="num">${t.actions}</td><td class="num">${esc(duration(t.seconds))}</td></tr>`).join("")}</tbody></table>` : `<p class="muted">Jarvis did no tasks on this day.</p>`}</section>

<footer><a class="btn secondary" href="/export.csv?from=${r.date}&to=${r.date}">Export CSV</a><a class="btn secondary" href="/export.json?from=${r.date}&to=${r.date}">Export JSON</a><span class="muted" style="font-size:13px">Your activity never leaves this computer. Jarvis never records what you type, window titles or your clipboard.</span></footer>

<div class="business"><div><h3 style="font-size:18px">Bring Jarvis to your business</h3><p>${esc(BUSINESS_LINE)}</p>
<details><summary>Plan a team workflow</summary>
<p>Start with one recurring task. Who prepares it, who checks it, and what changes when something goes wrong?</p>
<p>Example request for Ferrata</p>
<blockquote>We update the same revenue chart each month. Can we use Parallax to map the steps, measure review time and keep sign-off with Finance?</blockquote>
<p>Use a general description. Leave out customer names, files and financial data.</p></details></div><a class="btn" href="${BUSINESS_URL}" target="_blank" rel="noopener noreferrer">Ask Ferrata about Parallax</a></div>
</main></body></html>`;
}
