/**
 * The activity panel. It drops from the island over the person's work and shows the work as it happens: the request, each
 * window Jarvis looked at (with a small picture), the model's words as they are written, every step and what came of it,
 * a question, what is waiting for a yes (with exactly what would go out), errors and the result. A box at the bottom
 * takes the next request.
 *
 * It never takes the keyboard: its buttons work on the first click, and only a click into one of its boxes asks the app
 * for the keyboard, which goes back when the box is left. Drag it by its top. Pin it to keep it up after a task.
 */
import { baseCss, fontFaces, mark } from "./theme.ts";

const icon = (d: string) => `<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="square"/></svg>`;

export function panelPage(token: string, opts: { inlineFonts?: boolean; initial?: unknown; thumbs?: Record<number, string> } = {}): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="/favicon.svg" type="image/svg+xml">
<title>Jarvis</title>
<style>${fontFaces(opts.inlineFonts ?? false)}${baseCss()}
body{--body:-apple-system,BlinkMacSystemFont,system-ui,sans-serif;--display:var(--body);--mono:ui-monospace,monospace;line-height:1.45}
html,body{background:var(--canvas);min-height:100%;-webkit-user-select:none;user-select:none;cursor:default}
main{padding:0 14px 12px;display:flex;flex-direction:column;gap:10px}
[hidden]{display:none!important}
.top{display:flex;align-items:center;gap:8px;height:40px;margin:0 -4px 0 0}
.top .m svg{color:var(--ink)}
.brand{font-size:14px;font-weight:650;color:var(--ink)}
.state{font-size:12px;color:var(--steel);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tools{margin-left:auto;display:flex;gap:2px;flex-shrink:0}
.ic{width:28px;height:28px;border:0;background:none;color:var(--slate);border-radius:8px;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;padding:0}
.ic:hover{background:var(--line)}.ic.on{background:var(--ink);color:var(--surface)}
button{cursor:pointer}button:focus-visible,input:focus-visible{outline:2px solid var(--steel);outline-offset:2px}
.btn{font:550 13px var(--body);letter-spacing:0;text-transform:none;border:0;border-radius:10px;padding:8px 13px;background:var(--ink);color:var(--surface)}
.btn.secondary{background:var(--line);color:var(--slate)}.btn.small{padding:6px 11px;font-size:12px}
.btn:hover{opacity:.86}.btn:active{transform:scale(.98)}
.req{font-size:17px;line-height:1.35;color:var(--ink);font-weight:550;overflow-wrap:anywhere;-webkit-user-select:text;user-select:text}
.req.live{color:var(--steel);font-weight:450}
.feed{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:9px;max-height:300px;overflow-y:auto;overscroll-behavior:contain}
.feed li{display:grid;grid-template-columns:18px 1fr auto;gap:2px 8px;align-items:start;font-size:13.5px;color:var(--ink)}
.feed .g{height:19px;display:flex;align-items:center;justify-content:center;color:var(--steel)}
.feed .t{overflow-wrap:anywhere;white-space:pre-line;-webkit-user-select:text;user-select:text}
.feed .d{grid-column:2/-1;font-size:12px;color:var(--steel);overflow-wrap:anywhere;-webkit-user-select:text;user-select:text}
.feed .look .t{color:var(--steel);font-size:12.5px}
.feed .shot{grid-column:2/-1;display:block;max-width:190px;max-height:108px;border-radius:6px;border:1px solid var(--line);margin-top:3px}
.feed .model .t{color:var(--slate)}
.feed .answer .t{color:var(--slate)}
.live .t:after{content:"";display:inline-block;width:7px;height:13px;margin-left:3px;background:var(--steel);vertical-align:-2px}
.tag{font-size:11px;font-weight:550;border-radius:999px;padding:1px 8px;white-space:nowrap;margin-top:1px}
.tag.pos{background:var(--pos-bg);color:var(--pos-ink)}.tag.neg{background:var(--neg-bg);color:var(--neg-ink)}.tag.warn{background:var(--warn-bg);color:var(--warn-ink)}
.card{border-radius:12px;background:var(--surface);padding:12px 13px;display:flex;flex-direction:column;gap:8px}
.card.ask{box-shadow:0 0 0 2px var(--ink)}
.card .h{font-size:15px;font-weight:650;color:var(--ink)}
.card .a{font-size:13.5px;color:var(--ink);overflow-wrap:anywhere}
.card .r{font-size:12.5px;color:var(--steel)}
.out{font:400 12.5px/1.5 var(--body);white-space:pre-wrap;overflow-wrap:anywhere;max-height:170px;overflow:auto;background:var(--canvas);border-radius:8px;padding:9px 11px;margin:0;color:var(--slate);-webkit-user-select:text;user-select:text}
.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.row .grow{margin-left:auto}
.row input{flex:1;min-width:0;font:400 14px var(--body);border:0;border-radius:9px;background:var(--canvas);padding:8px 10px;color:var(--ink)}
.err{background:var(--neg-bg);color:var(--neg-ink);border-radius:12px;padding:10px 12px;font-size:13.5px;font-weight:500;overflow-wrap:anywhere}
.result{font-size:14px;white-space:pre-line;overflow-wrap:anywhere;color:var(--ink);-webkit-user-select:text;user-select:text}
.planned{background:var(--warn-bg);color:var(--warn-ink)}.planned p{color:var(--warn-ink);font-weight:600;font-size:13.5px}
.compose{display:flex;gap:8px;align-items:center;padding:5px 6px 5px 13px;background:var(--surface);border-radius:13px}
.compose input{font:400 15px var(--body);flex:1;min-width:0;background:none;border:0;outline:none;padding:6px 0;color:var(--ink)}
.compose:focus-within{box-shadow:0 0 0 2px var(--steel)}.compose input::placeholder{color:var(--steel)}
.talk{display:inline-flex;align-items:center;gap:8px}.talk.on{background:var(--pos-bg);color:var(--pos-ink)}
.foot{display:flex;gap:8px;align-items:center;font-size:12px;color:var(--steel)}
.foot .link{background:none;border:0;padding:0;font:550 12px var(--body);color:var(--slate)}
.mode{border-radius:999px;padding:2px 9px;font-weight:600;font-size:11.5px}
.mode.dry{background:var(--warn-bg);color:var(--warn-ink)}.mode.drive{background:var(--pos-bg);color:var(--pos-ink)}.mode.guide{background:var(--line);color:var(--slate)}
.hint{font-size:12px;color:var(--steel)}
.sug a{font-size:13px;font-weight:600}
@media(prefers-reduced-motion:no-preference){.live .t:after{animation:blink 1s steps(2) infinite}@keyframes blink{50%{opacity:0}}}
@media(prefers-color-scheme:dark){html,body{--ink:#f7f6f3;--slate:#e8e6e1;--steel:#b3afa7;--surface:#2b2a27;--canvas:#1a1917;--line:#403e3a;--line-2:#37352f;--pos-bg:#22331f;--pos-ink:#a9d3a5;--neg-bg:#3d2221;--neg-ink:#f0b3b1;--warn-bg:#3a3018;--warn-ink:#ecd397}.btn,.ic.on{color:#111}.btn.secondary{color:var(--ink)}.top .m svg{background:#fff;border-radius:4px}}
</style></head><body><main>
<div class="top"><span class="m" style="display:flex">${mark(18)}</span><span class="brand">Jarvis</span><span class="state" id="stateLine"></span>
<div class="tools"><button type="button" class="ic" id="pauseBtn" title="Pause" aria-label="Pause" onclick="togglePause()" hidden>${icon("M4.5 3v8M9.5 3v8")}</button><button type="button" class="ic" id="stopBtn" title="Stop" aria-label="Stop" onclick="stopNow()" hidden>${icon("M3.5 3.5h7v7h-7z")}</button><button type="button" class="ic" id="pinBtn" title="Keep this panel up" aria-label="Keep this panel up" onclick="togglePin()">${icon("M5 2h4v4l2 2.5H3L5 6zM7 8.5V13")}</button><button type="button" class="ic" title="Close" aria-label="Close" onclick="closeP()">${icon("M3.5 3.5l7 7M10.5 3.5l-7 7")}</button></div></div>
<p id="heard" class="req" hidden></p>
<ul class="feed" id="steps" aria-live="polite" hidden></ul>
<div id="cf" class="card ask" hidden><p class="h" id="cfTitle"></p><p class="a" id="cfAction"></p><pre class="out" id="cfDetails" hidden></pre><p class="r" id="cfReason"></p><div class="row"><button type="button" class="btn secondary" id="cfNo" onclick="answerYes(false)">Not now</button><span class="grow"></span><button type="button" class="btn secondary" id="cfIdle" onclick="answerYes(true,true)" hidden>When I’m idle</button><button type="button" class="btn" id="cfYes" onclick="answerYes(true)">Allow once</button></div></div>
<div id="q" class="card ask" hidden><p class="h" id="qText"></p><form class="row" action="javascript:void 0" onsubmit="return goAnswer(event)"><input id="qInput" autocomplete="off" placeholder="Your answer"><button class="btn" type="submit">Send</button></form></div>
<div id="err" class="err" role="alert" hidden></div>
<div id="resultBox" class="card" hidden><p class="result" id="result"></p></div>
<p id="sug" class="sug" hidden><a href="#" onclick="followSuggestion();return false" id="sugText"></a></p>
<div id="planned" class="card planned" hidden><p>Planned only. Switch to Drive to do it.</p><div class="row"><button type="button" class="btn small" onclick="redo()">Switch to Drive and do it</button></div></div>
<p id="voiceHint" class="hint" hidden></p>
<form class="compose" onsubmit="return goAsk(event)"><input id="ask" aria-label="Ask Jarvis" autocomplete="off" placeholder="What would you like to do?"><button type="button" class="btn secondary small talk" id="talk" onclick="toggleTalk()"><span id="talkText">Talk</span></button><button type="submit" class="btn small" aria-label="Run request">↵</button></form>
<div class="foot"><span class="mode dry" id="modeChip">Dry run</span><button type="button" class="link" id="modeBtn" onclick="toggleMode()">Switch to Drive</button><button type="button" class="link" style="margin-left:auto" onclick="post('/api/open',{what:'setup'})">Choose model</button></div>
<p class="hint" id="hint">⌃ ⌥ Space for voice  ·  Esc twice to stop</p>
</main>
<script>
var TOKEN=${JSON.stringify(token)};var last=-1;var S=${JSON.stringify(opts.initial ?? null).replace(/</g, "\\u003c")};var SHOTS=${JSON.stringify(opts.thumbs ?? {})};
function H(){return{'x-jarvis-token':TOKEN,'content-type':'application/json'}}
function post(u,b){return fetch(u,{method:'POST',headers:H(),body:JSON.stringify(b||{})}).then(function(r){return r.json()})}
function $(i){return document.getElementById(i)}
function tell(m){try{window.webkit.messageHandlers.jarvis.postMessage(m);return true}catch(e){return false}}
var LABEL={planned:'would run','would-ask':'would ask you',refused:'refused',done:'done',failed:'failed',waiting:'waiting for you'};
var TAG={planned:'tag warn','would-ask':'tag warn',refused:'tag neg',done:'tag pos',failed:'tag neg',waiting:'tag warn'};
var GLYPH={look:'M1.5 7c2-3.2 9-3.2 11 0-2 3.2-9 3.2-11 0zM7 6v2',model:'M2 3.5h10M2 7h10M2 10.5h6',step:'M3 7h8M8 4l3 3-3 3',answer:'M3 3h8v6H7l-3 2.5V9H3z'};
var rows={};
function el(t,c,x){var e=document.createElement(t);if(c)e.className=c;if(x!==undefined)e.textContent=x;return e}
function set(e,x){if(e.textContent!==x)e.textContent=x}
function glyph(k){var s='http://www.w3.org/2000/svg',v=document.createElementNS(s,'svg'),p=document.createElementNS(s,'path');v.setAttribute('width','13');v.setAttribute('height','13');v.setAttribute('viewBox','0 0 14 14');p.setAttribute('d',GLYPH[k]||GLYPH.step);p.setAttribute('fill','none');p.setAttribute('stroke','currentColor');p.setAttribute('stroke-width','1.5');v.appendChild(p);return v}
function shot(li,id){var i=el('img','shot');i.alt='The window Jarvis looked at';li.appendChild(i);if(SHOTS[id]){i.src=SHOTS[id];return}
fetch('/api/panel/thumb?id='+id,{headers:H()}).then(function(r){return r.json()}).then(function(j){if(j.data){i.src=j.data}else i.remove()}).catch(function(){i.remove()})}
function feed(list){var ul=$('steps'),stick=ul.scrollHeight-ul.scrollTop-ul.clientHeight<40,seen={};
list.forEach(function(it){seen[it.id]=1;var r=rows[it.id];if(!r){var li=el('li',it.kind);var g=el('span','g');g.appendChild(glyph(it.kind));li.appendChild(g);r=rows[it.id]={li:li,t:el('span','t'),k:el('span',''),d:el('span','d')};li.appendChild(r.t);li.appendChild(r.k);li.appendChild(r.d);if(it.thumb)shot(li,it.id);ul.appendChild(li)}
r.li.className=it.kind+(it.live?' live':'');set(r.t,it.text||(it.live?'Thinking':''));r.k.className=TAG[it.state]||'';set(r.k,LABEL[it.state]||'');r.k.hidden=!LABEL[it.state];set(r.d,it.detail||'');r.d.hidden=!it.detail});
Object.keys(rows).forEach(function(id){if(!seen[id]){rows[id].li.remove();delete rows[id]}});
ul.hidden=!list.length;if(stick)ul.scrollTop=ul.scrollHeight}
function render(p){if(!p||p.seq===last||p.mode===undefined)return;last=p.seq;S=p;
var m=p.mode||'dry';$('modeChip').className='mode '+m;$('modeChip').textContent=m==='dry'?'Dry run':m==='drive'?'Drive':'Guide';$('modeBtn').textContent=m==='drive'?'Switch to Dry run':'Switch to Drive';
var busy=p.status==='working'||p.status==='waiting'||p.status==='question';
set($('stateLine'),p.confirm||p.question?'needs you':p.paused?'paused':busy?'working'+(p.model?' with '+p.model:''):p.speaking?'speaking':p.session||p.status==='listening'?'listening':p.wake?'say \\u201cJarvis\\u201d':'');
$('pauseBtn').hidden=!busy;$('stopBtn').hidden=!busy;$('pauseBtn').className='ic'+(p.paused?' on':'');$('pauseBtn').title=p.paused?'Go on':'Pause';$('pauseBtn').setAttribute('aria-label',$('pauseBtn').title);
$('pinBtn').className='ic'+(p.pinned?' on':'');$('pinBtn').setAttribute('aria-pressed',p.pinned?'true':'false');
$('err').hidden=!p.error;$('err').textContent=p.error||'';
var live=!!p.partial||p.status==='listening';var words=live?(p.partial||'Listening\\u2026'):(p.task||p.heard||'');
$('heard').hidden=!words;$('heard').className='req'+(live?' live':'');set($('heard'),words);
$('q').hidden=!p.question;$('qText').textContent=p.question||'';
feed(p.feed&&p.feed.length?p.feed:(p.steps||[]).map(function(s,i){return{id:'s'+i,kind:'step',text:s.text,state:s.state,detail:s.detail}}));
$('resultBox').hidden=!p.result||p.plannedOnly;$('result').textContent=p.result||'';
$('planned').hidden=!p.plannedOnly;
var talking=p.session||p.status==='listening';$('talk').className='btn secondary small talk'+(talking?' on':'');$('talkText').textContent=p.speaking?'Speaking':talking?'Stop Talk':'Talk';
var c=p.confirm;var hear=p.session||p.wake;
$('voiceHint').hidden=!(talking||(c&&hear));
$('voiceHint').textContent=c?(c.voiceEligible?'Say “confirm” to continue or “cancel” to stop.':'Read this one and answer it here. A spoken yes is not enough.'):'Say “stop” to cancel a task or “stop listening” to turn Talk off.';
$('cf').hidden=!c;if(c){$('cfTitle').textContent=c.title;$('cfAction').textContent=c.action||'';$('cfAction').hidden=!c.action;$('cfDetails').textContent=c.details||'';$('cfDetails').hidden=!c.details;$('cfReason').textContent=c.reason||'';$('cfReason').hidden=!c.reason;$('cfYes').textContent=c.allow;$('cfNo').textContent=c.deny;$('cfIdle').hidden=!c.idle;$('cf').dataset.id=c.id}
$('sug').hidden=!p.suggestion;$('sugText').textContent=p.suggestion?p.suggestion.text:'';
clearTimeout(window.autoClose);
if((p.status==='finished'||p.status==='idle')&&(p.feed||[]).length&&!p.pinned&&!p.error&&!p.plannedOnly&&!p.confirm&&!p.question&&!p.suggestion&&!p.session&&!p.partial&&!typing)window.autoClose=setTimeout(function(){tell('tuck')},Math.min(12000,4000+(p.result||'').length*35))}
var typing=false;
function poll(){fetch('/api/panel?since='+last,{headers:H()}).then(function(r){return r.json()}).then(render).catch(function(){})}
new ResizeObserver(function(){tell('height:'+Math.ceil(document.querySelector('main').getBoundingClientRect().height))}).observe(document.querySelector('main'));
if(S&&S.mode){var first=S;render(first)}else{poll();setInterval(poll,200)}
document.querySelectorAll('input').forEach(function(i){
i.addEventListener('pointerdown',function(){typing=true;tell('keyboard');setTimeout(function(){i.focus()},60)});
i.addEventListener('focus',function(){typing=true});
i.addEventListener('blur',function(){typing=false});
i.addEventListener('keydown',function(e){if(e.key==='Escape')doneTyping(i)})});
function doneTyping(i){typing=false;i.blur();tell('keyboard-off')}
function toggleMode(){var drive=$('modeBtn').textContent==='Switch to Drive';post('/api/mode',{mode:drive?'drive':'dry'}).then(poll)}
function redo(){post('/api/redo-drive').then(function(j){if(!j.ok){$('err').hidden=false;$('err').textContent=j.error}poll()})}
function goAnswer(e){e.preventDefault();var t=$('qInput').value.trim();if(!t)return false;$('qInput').value='';doneTyping($('qInput'));post('/api/answer',{text:t}).then(poll);return false}
function goAsk(e){e.preventDefault();var t=$('ask').value.trim();if(!t)return false;$('ask').value='';doneTyping($('ask'));post('/api/ask',{text:t}).then(function(j){if(j&&!j.ok){$('err').hidden=false;$('err').textContent=j.error}poll()});return false}
function answerYes(ok,idle){post('/api/confirm',{id:$('cf').dataset.id,ok:ok,idle:!!idle}).then(poll)}
function togglePause(){post('/api/pause',{on:!(S&&S.paused)}).then(poll)}
function stopNow(){post('/api/stop').then(poll)}
function togglePin(){post('/api/pin',{on:!(S&&S.pinned)}).then(poll)}
function followSuggestion(){post('/api/suggestion').then(poll)}
function toggleTalk(){if(!tell('talk')){$('err').hidden=false;$('err').textContent='Talking works in the Jarvis panel on your Mac.'}}
function closeP(){if(!tell('close'))post('/api/panel/close')}
</script>
</body></html>`;
}
