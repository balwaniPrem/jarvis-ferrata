/**
 * The confirm prompt: the window that asks the person before Jarvis sends, deletes, pays, submits, posts, approves or
 * types into a password field. It is drawn by Jarvis (helper `confirm`, or the menu bar app), answered only by a
 * person: the window drops any click Jarvis itself posted, and "Not now" is the default.
 */
import { baseCss, esc, fontFaces, mark } from "./theme.ts";

export function confirmPage(req: { title: string; body: string; action: string; reason: string; allowLabel?: string; details?: string }, opts: { inlineFonts?: boolean } = {}): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Jarvis needs your answer</title>
<style>${fontFaces(opts.inlineFonts ?? true)}${baseCss()}
body{background:var(--surface);padding:22px 24px;display:flex;flex-direction:column;gap:14px;min-height:100vh}
.top{display:flex;align-items:center;gap:10px}
.what{border:1px solid var(--line);background:var(--canvas);padding:12px 14px;font-family:var(--mono);font-size:13px;color:var(--ink);word-break:break-word}
.why{color:var(--slate);font-size:14px}
.row{display:flex;gap:10px;margin-top:auto}
.row .btn{flex:1}
.foot{font-size:12px;color:var(--steel)}
</style></head><body>
<div class="top">${mark(20)}<span class="label">Jarvis is waiting for you</span><span class="chip warn" style="margin-left:auto">Needs your yes</span></div>
<h2 style="font-size:22px">${esc(req.title)}</h2>
<div class="what">${esc(req.action)}</div>${req.details ? `
<div class="what" style="white-space:pre-wrap;max-height:150px;overflow:auto">${esc(req.details)}</div>` : ""}
<p class="why">${esc(req.body)} ${esc(req.reason)}</p>
<div class="row">
  <button class="btn secondary" id="deny" autofocus onclick="answer('deny')">Not now</button>
  <button class="btn" id="allow" onclick="answer('allow')">${esc(req.allowLabel ?? "Allow once")}</button>
</div>
<p class="foot">Nothing happens unless you allow it. Esc twice stops Jarvis at any time.</p>
<script>
function answer(a){try{window.webkit.messageHandlers.jarvis.postMessage(a)}catch(e){document.title=a}}
document.addEventListener('keydown',function(e){if(e.key==='Escape')answer('deny')});
</script>
</body></html>`;
}
