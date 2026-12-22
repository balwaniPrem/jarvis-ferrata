/** UNUSED since 0.2.1, outside the build (tsconfig exclude, imported by nothing). Remove with: git rm src/ui/ready.ts */
/**
 * The "Jarvis is ready" panel the menu bar app shows near its icon after setup: how to use Jarvis, which mode it is
 * in and how to switch, and a box to type the first request right away. Buttons post `ask:<text>`, `mode:drive` or
 * `close` to the app.
 */
import { baseCss, esc, fontFaces, mark } from "./theme.ts";

export function readyPage(o: { mode: "dry" | "drive" | "guide"; voice: boolean; watching: boolean; provider: string }, opts: { inlineFonts?: boolean } = {}): string {
  const modeName = o.mode === "dry" ? "Dry run" : o.mode === "drive" ? "Drive" : "Guide";
  const modeLine = o.mode === "dry"
    ? "Jarvis plans and acts on nothing. Switch to Drive to let it act: it still asks you before anything that sends, deletes, pays, submits, posts or approves."
    : o.mode === "drive"
      ? "Jarvis acts, and asks you before anything that sends, deletes, pays, submits, posts or approves. Esc twice stops it."
      : "Jarvis points and explains. It never acts.";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Jarvis is ready</title>
<style>${fontFaces(opts.inlineFonts ?? true)}${baseCss()}
body{background:var(--surface);padding:20px 22px;display:flex;flex-direction:column;gap:14px}
.top{display:flex;align-items:center;gap:10px}
.ways{display:grid;grid-template-columns:1fr 1fr;gap:1px;background:var(--line);border:1px solid var(--line)}
.way{background:var(--canvas);padding:12px 14px;display:flex;flex-direction:column;gap:4px;font-size:14px}
.way .k{font-family:var(--mono);font-size:12px;font-weight:500;color:var(--ink)}
.mode{display:flex;gap:12px;align-items:flex-start;font-size:14px;color:var(--slate)}
.ask{display:flex;gap:8px}
.ask input{flex:1}
.row{display:flex;gap:8px;justify-content:flex-end}
</style></head><body>
<div class="top">${mark(20)}<h2 style="font-size:20px">Jarvis is ready</h2><span class="chip pos" style="margin-left:auto">${o.watching ? "Watching" : "Ready"}</span></div>
<div class="ways">
<div class="way"><span class="k">Click and type</span><span>Click the Jarvis icon in the menu bar and choose Ask Jarvis.</span></div>
<div class="way"><span class="k">Hold Control-Option-Space</span><span>${o.voice ? "Hold the keys and talk; let go to send." : "Talk once voice is on in Settings. Typing always works."}</span></div>
</div>
<div class="mode"><span class="chip warn" id="modeChip">${esc(modeName)}</span><span id="modeLine">${esc(modeLine)}</span></div>
<form class="ask" onsubmit="go(event)"><input id="t" autofocus placeholder="Type your first request, for example: open TextEdit, then type hello" autocomplete="off"><button class="btn" type="submit">Go</button></form>
<div class="row">${o.mode === "dry" ? `<button class="btn secondary" id="drive" onclick="toDrive()">Switch to Drive</button>` : ""}<button class="btn secondary" onclick="post('close')">Close</button></div>
<p class="muted" style="font-size:12px">Thinking with ${esc(o.provider)}. Esc twice stops Jarvis at any time.</p>
<script>
function post(m){try{window.webkit.messageHandlers.jarvis.postMessage(m)}catch(e){document.title=m}}
function toDrive(){post('mode:drive');document.getElementById('modeChip').textContent='Drive';document.getElementById('modeLine').textContent='Jarvis acts, and asks you before anything that sends, deletes, pays, submits, posts or approves. Esc twice stops it.';document.getElementById('drive').remove();document.getElementById('t').focus()}
function go(e){e.preventDefault();var t=document.getElementById('t').value.trim();if(t)post('ask:'+t)}
window.addEventListener('load',function(){document.getElementById('t').focus()});
</script>
</body></html>`;
}
