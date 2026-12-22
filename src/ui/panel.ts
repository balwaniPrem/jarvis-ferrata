/**
 * The Jarvis panel, shown near the top of the screen: what Jarvis heard (live while the person talks), its plan step
 * by step, a question with a reply box (the answer continues the same task), what is waiting for a yes, and the
 * result. The mode is a large chip with a one-click switch; a task that finished in Dry run says "Planned only" with a
 * button to switch to Drive and do it. A box at the bottom takes the next request.
 */
import { baseCss, fontFaces, mark } from "./theme.ts";

export function panelPage(token: string, opts: { inlineFonts?: boolean; initial?: unknown } = {}): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="/favicon.svg" type="image/svg+xml">
<title>Jarvis</title>
<style>${fontFaces(opts.inlineFonts ?? false)}${baseCss()}
html,body{background:var(--surface);min-height:100%}
main{padding:16px 18px 18px;display:flex;flex-direction:column;gap:12px}
.top{display:flex;align-items:center;gap:10px}
.brand{font-family:var(--display);font-weight:800;font-size:17px;letter-spacing:-0.02em}
.mode{margin-left:auto;display:flex;align-items:center;gap:8px}
.big{font-family:var(--mono);font-size:13px;font-weight:500;letter-spacing:.12em;text-transform:uppercase;padding:6px 14px;border-radius:999px;border:1px solid}
.big.dry{background:var(--warn-bg);border-color:var(--warn-line);color:var(--warn-ink)}
.big.drive{background:var(--ink);border-color:var(--ink);color:var(--surface)}
.big.guide{background:var(--surface);border-color:var(--line);color:var(--slate)}
.btn.small{padding:6px 12px;font-size:13px}
.block{border:1px solid var(--line);background:var(--canvas);padding:12px 14px;display:flex;flex-direction:column;gap:6px}
.block .label{margin-bottom:2px}
.heard{font-size:17px;color:var(--ink)}
.heard.live{color:var(--slate)}
.steps{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}
.steps li{display:grid;grid-template-columns:1fr auto;gap:10px;align-items:start;font-size:14px}
.steps .cmd{font-family:var(--mono);font-size:13px;color:var(--ink);word-break:break-word}
.steps .why{grid-column:1/-1;font-size:13px;color:var(--steel)}
.q{border:2px solid var(--ink);background:var(--surface);padding:12px 14px;display:flex;flex-direction:column;gap:8px}
.q p{font-size:16px;font-weight:600}
.row{display:flex;gap:8px}
.row input{flex:1;font-size:15px}
.result{font-size:15px}
.planned{background:var(--warn-bg);border:1px solid var(--warn-line);padding:12px 14px;display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap}
.planned p{color:var(--warn-ink);font-weight:600}
.err{background:var(--neg-bg);border:1px solid var(--neg-line);color:var(--neg-ink);padding:10px 12px;font-size:15px;font-weight:500}
.foot{display:flex;gap:8px;align-items:center}
.foot .muted{font-size:12px;margin-right:auto}
.dot{display:inline-block;width:8px;height:8px;border-radius:999px;background:var(--neg-ink);margin-right:6px;vertical-align:1px}
.voice{display:flex;align-items:center;gap:12px}
.voice p{font-size:13px;color:var(--steel);flex:1}
.talk{display:inline-flex;align-items:center;gap:10px;font-family:var(--body);font-weight:600;font-size:16px;padding:12px 20px;border:1px solid var(--ink);background:var(--ink);color:var(--surface);cursor:pointer}
.talk.on{background:var(--neg-bg);border-color:var(--neg-line);color:var(--neg-ink)}
.talk svg{flex-shrink:0}
.cf{border:2px solid var(--ink);background:var(--surface);padding:12px 14px;display:flex;flex-direction:column;gap:8px}
.cf .t{font-size:16px;font-weight:600}
.cf .a{font-family:var(--mono);font-size:13px}
.cf .r{font-size:13px;color:var(--steel)}
.sug a{font-size:14px;font-weight:600}
body{--body:-apple-system,BlinkMacSystemFont,system-ui,sans-serif;--display:var(--body);--mono:ui-monospace,monospace;background:var(--canvas);line-height:1.4}
main{padding:16px 20px;gap:12px}
.brand{font-size:16px;font-weight:650}.top{gap:8px}.top svg{color:var(--ink)}
.btn,.big,.talk,.btn.small{font:550 13px var(--body);letter-spacing:0;text-transform:none;border:0;border-radius:11px;padding:8px 13px}
.btn,.talk{background:var(--ink);color:white;box-shadow:0 3px 8px #11111112}
.btn.secondary,.big{background:var(--line);color:var(--slate);box-shadow:none}
.big{padding:4px 9px}.big.drive{color:var(--pos-ink);background:var(--pos-bg)}
button{cursor:pointer;transition:transform .22s cubic-bezier(.2,.8,.3,1),opacity .2s}
button:hover{opacity:.84}button:active{transform:scale(.97)}button:focus-visible,input:focus-visible{outline:2px solid var(--steel);outline-offset:2px}
.compose{order:-1;display:flex;gap:9px;align-items:center;padding:9px 10px 9px 16px;background:var(--surface);box-shadow:0 4px 18px #1111110b,inset 0 0 0 1px #fff;border-radius:18px}
.top{order:-2}.compose input#ask{font:400 21px var(--body);letter-spacing:-.5px;flex:1;min-width:0;background:none;border:0;outline:none;padding:5px 0;color:var(--ink);box-shadow:none}
.compose:focus-within{box-shadow:0 0 0 3px var(--line)}.compose input::placeholder{color:var(--steel)}
.compose .talk{padding:11px 16px;border-radius:12px}.talk.on{background:var(--pos-bg);color:var(--pos-ink)}
.voice{order:-1;gap:6px}.voice p{font-size:12px}.modelLink{background:none;color:var(--ink);border:0;font:550 13px var(--body);padding:3px}
.cf,.q,.block,.planned,.err,.row input{border-radius:14px;border:none;background:var(--surface)}
.cf,.q,.err{order:-1}.cf{box-shadow:0 0 0 2px var(--line)}.cf .a,.steps .cmd{font:500 14px var(--body)}
.steps{max-height:122px;overflow:auto}.result{white-space:pre-line;overflow-wrap:anywhere}.foot{margin-top:2px}
#voiceHint{color:var(--steel);margin:0!important}.label{letter-spacing:.05em;font-size:11px}
.wave{display:flex;gap:3px;height:16px;align-items:center}.wave i{width:3px;height:6px;background:currentColor;border-radius:5px}.wave i:nth-child(2){height:14px;animation-delay:-.3s}.wave i:nth-child(3){height:10px;animation-delay:-.2s}.wave i:nth-child(4){height:16px;animation-delay:-.5s}
@media(prefers-reduced-motion:no-preference){.on .wave i{animation-name:wave;animation-duration:.65s;animation-direction:alternate;animation-iteration-count:infinite;animation-timing-function:cubic-bezier(.33,.1,.2,1)}@keyframes wave{to{transform:scaleY(.38)}}}
@media(prefers-color-scheme:dark){html,body{--ink:#f7f6f3;--slate:#e8e6e1;--steel:#c9c6c0;--surface:#292825;--canvas:#1a1917;--line:#44423e;--line-2:#37352f;background:var(--canvas)}.btn,.talk{color:#111}.btn.secondary{color:var(--ink)}.top svg{background:#fff;border-radius:5px}}
</style></head><body><main>
<div class="top">${mark(20)}<span class="brand">Jarvis</span>
<div class="mode"><span class="big dry" id="modeChip">Dry run</span><button type="button" class="btn secondary small" id="modeBtn" onclick="toggleMode()">Switch to Drive</button></div></div>
<div class="voice"><p id="voiceLine" aria-live="polite"></p><button type="button" class="modelLink" onclick="post('/api/open',{what:'setup'})">Choose model ›</button></div>
<p id="voiceHint" hidden style="font-size:13px;line-height:1.5;margin:4px 0 12px">Say “stop” to cancel a task or “stop listening” to turn Talk off.</p>
<div id="err" class="err" hidden></div>
<div id="heardBox" class="block" hidden><span class="label" id="heardLabel">You said</span><p class="heard" id="heard"></p></div>
<div id="q" class="q" hidden><p id="qText"></p><form class="row" action="javascript:void 0" onsubmit="return goAnswer(event)"><input id="qInput" autocomplete="off" placeholder="Your answer"><button class="btn" type="submit">Send</button></form></div>
<div id="planBox" class="block" hidden><span class="label" id="planLabel">Plan</span><ul class="steps" id="steps"></ul></div>
<div id="cf" class="cf" hidden><p class="t" id="cfTitle"></p><p class="a" id="cfAction"></p><p class="r" id="cfReason"></p><div class="row"><button type="button" class="btn secondary" id="cfNo" onclick="answerYes(false)">Not now</button><button type="button" class="btn" id="cfYes" onclick="answerYes(true)">Allow once</button></div></div>
<div id="resultBox" class="block" hidden><span class="label">Result</span><p class="result" id="result"></p></div>
<p id="sug" class="sug" hidden><a href="#" onclick="followSuggestion();return false" id="sugText"></a></p>
<div id="planned" class="planned" hidden><p>Planned only. Switch to Drive to do it.</p><button type="button" class="btn small" onclick="redo()">Switch to Drive and do it</button></div>
<form class="compose" onsubmit="return goAsk(event)"><input id="ask" aria-label="Ask Jarvis" autocomplete="off" placeholder="What would you like to do?"><button type="button" class="talk" id="talk" onclick="toggleTalk()"><span aria-hidden="true" class="wave"><i></i><i></i><i></i><i></i><i></i></span><span id="talkText">Talk</span></button><button type="submit" class="btn" aria-label="Run request">↵</button></form>
<div class="foot"><span class="muted" id="hint">⌃ ⌥ Space for voice  ·  Esc twice to stop</span><button type="button" class="btn secondary small" onclick="closeP()">Close</button></div>
</main>
<script>
var TOKEN=${JSON.stringify(token)};var last=-1;var S=${JSON.stringify(opts.initial ?? null)};
function H(){return{'x-jarvis-token':TOKEN,'content-type':'application/json'}}
function post(u,b){return fetch(u,{method:'POST',headers:H(),body:JSON.stringify(b||{})}).then(function(r){return r.json()})}
function $(i){return document.getElementById(i)}
var LABEL={planned:'would run','would-ask':'would ask you',refused:'refused',done:'done',failed:'failed',waiting:'waiting for your yes',said:''};
var CHIP={planned:'chip warn','would-ask':'chip warn',refused:'chip neg',done:'chip pos',failed:'chip neg',waiting:'chip warn',said:''};
function render(p){if(!p||p.seq===last)return;last=p.seq;
var m=p.mode||'dry';$('modeChip').className='big '+m;$('modeChip').textContent=m==='dry'?'Dry run':m==='drive'?'Drive':'Guide';$('modeBtn').textContent=m==='drive'?'Switch to Dry run':'Switch to Drive';
$('err').hidden=!p.error;$('err').textContent=p.error||'';
var live=p.status==='listening';
$('heardBox').hidden=!(live||p.heard);$('heardLabel').innerHTML=live?'<span class="dot"></span>Listening':'You said';
$('heard').className='heard'+(live?' live':'');$('heard').textContent=live?(p.partial||'\\u2026'):(p.heard||'');
$('q').hidden=!p.question;$('qText').textContent=p.question||'';
var ul=$('steps');ul.innerHTML='';(p.steps||[]).forEach(function(s){var li=document.createElement('li');var c=document.createElement('span');c.className='cmd';c.textContent=s.text;li.appendChild(c);
if(LABEL[s.state]){var k=document.createElement('span');k.className=CHIP[s.state];k.textContent=LABEL[s.state];li.appendChild(k)}
if(s.detail){var w=document.createElement('span');w.className='why';w.textContent=s.detail;li.appendChild(w)}ul.appendChild(li)});
$('planBox').hidden=!(p.steps&&p.steps.length);$('planLabel').textContent=p.mode==='dry'?'Plan (Dry run: nothing is done)':'Steps';
$('resultBox').hidden=!p.result||p.plannedOnly;$('result').textContent=p.result||'';
$('planned').hidden=!p.plannedOnly;
$('voiceLine').textContent=p.voice||'';
var talking=p.session||p.status==='listening';$('voiceHint').hidden=!talking;$('talk').className='talk'+(talking?' on':'');$('talkText').textContent=p.speaking?'Speaking':talking?'Stop Talk':'Talk';
var c=p.confirm;
$('voiceHint').hidden=!talking&&!c;
$('voiceHint').textContent=c?(c.voiceEligible?'Say “confirm” to continue or “cancel” to stop.':'Review this action in the panel.'):'Say “stop” to cancel a task or “stop listening” to turn Talk off.';
$('cf').hidden=!c;if(c){$('cfTitle').textContent=c.title;$('cfAction').textContent=c.action||'';$('cfAction').hidden=!c.action;$('cfReason').textContent=c.reason||'';$('cfReason').hidden=!c.reason;$('cfYes').textContent=c.allow;$('cfNo').textContent=c.deny;$('cf').dataset.id=c.id}
$('sug').hidden=!p.suggestion;$('sugText').textContent=p.suggestion?p.suggestion.text:'';
clearTimeout(window.autoClose);var allDone=(p.steps||[]).length>0&&(p.steps||[]).every(function(x){return x.state==='done'||x.state==='said'});if(p.status==='finished'&&allDone&&!p.error&&!p.plannedOnly&&!p.confirm&&!p.question&&!p.suggestion&&!p.session){window.autoClose=setTimeout(function(){if(!hovered)closeP()},4000)}
if(p.question){setTimeout(function(){$('qInput').focus()},30)}else if(p.status==='idle'||p.status==='finished'||p.status==='error'){if(document.activeElement!==$('ask'))setTimeout(function(){$('ask').focus()},30)}}
function poll(){fetch('/api/panel',{headers:H()}).then(function(r){return r.json()}).then(render).catch(function(){})}
new ResizeObserver(function(){var bridge=window.webkit?.messageHandlers?.jarvis;if(bridge)bridge.postMessage('height:'+Math.ceil(document.querySelector('main').getBoundingClientRect().height))}).observe(document.querySelector('main'));
if(S)render(S);else{poll();setInterval(poll,400)}
function toggleMode(){var drive=$('modeBtn').textContent==='Switch to Drive';post('/api/mode',{mode:drive?'drive':'dry'}).then(poll)}
function redo(){post('/api/redo-drive').then(function(j){if(!j.ok){$('err').hidden=false;$('err').textContent=j.error}poll()})}
function goAnswer(e){e.preventDefault();var t=$('qInput').value.trim();if(!t)return;$('qInput').value='';post('/api/answer',{text:t}).then(poll)}
function goAsk(e){e.preventDefault();var t=$('ask').value.trim();if(!t)return false;$('ask').value='';post('/api/ask',{text:t}).then(function(j){if(j&&!j.ok){$('err').hidden=false;$('err').textContent=j.error}poll()})}
var hovered=false;document.addEventListener('mouseenter',function(){hovered=true});document.addEventListener('mouseleave',function(){hovered=false});
function answerYes(ok){post('/api/confirm',{id:$('cf').dataset.id,ok:ok}).then(poll)}
function followSuggestion(){post('/api/suggestion').then(poll)}
function toggleTalk(){try{window.webkit.messageHandlers.jarvis.postMessage('talk')}catch(e){$('err').hidden=false;$('err').textContent='Talking works in the Jarvis panel on your Mac.'}}
function closeP(){try{window.webkit.messageHandlers.jarvis.postMessage('close')}catch(e){post('/api/panel/close')}}
</script>
</body></html>`;
}
