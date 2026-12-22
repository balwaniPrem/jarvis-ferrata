/**
 * Setup, as a short guided flow, one question per screen:
 *
 *   1  Which AI should Jarvis use?          ChatGPT, Claude, or something else (local, an API key, the demo)
 *   2  What Jarvis sends                    three or four plain lines, one "I understand"
 *   3  Let Jarvis see and use your screen   the two permissions, live, with Open Settings
 *   4  You're set                           where the icon is, the shortcut, the mode, a box for the first request
 *
 * Served by the local dashboard on 127.0.0.1 and shown in the menu bar app's window (or a browser). Every request it
 * makes carries the session token only Jarvis's own windows have. The step is saved, so closing the window keeps it;
 * Settings reopens the flow at any step. Technical words live only under "How this works".
 */
import type { Config } from "../config.ts";
import { disclosure, shortDisclosure } from "../disclosure.ts";
import { PROVIDER_NAMES } from "../models/index.ts";
import { PROVIDERS, type ProviderId } from "../models/types.ts";
import type { Permission } from "../platform/types.ts";
import { BUSINESS_LINE, BUSINESS_URL, baseCss, esc, fontFaces, mark } from "./theme.ts";

export const CLAUDE_LINE = "Anthropic does not offer Claude sign-in to other apps, so Claude uses Jarvis from the Claude app instead: Claude asks, Jarvis does it on your screen.";
export const NOTCH_NOTE = "Your menu bar is full, so the Jarvis icon may be hidden behind the camera notch. Hold Command and drag other icons out, or use Control-Option-Space.";

const KEY_PROVIDERS: ProviderId[] = ["openai", "anthropic", "gemini", "openrouter"];
const PANES = {
  screen: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
  accessibility: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
};
const CHECK = `<svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="M3.5 9.5 L7.5 13.5 L14.5 4.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square"/></svg>`;

export type FlowOptions = {
  inlineFonts?: boolean;
  keysSet?: Partial<Record<ProviderId, boolean>>;
  /** The step to open on (1 to 4). */
  step?: number;
  /** False when the menu bar icon cannot be seen (the notch, a full menu bar). */
  iconVisible?: boolean;
};

export function onboardingPage(config: Config, perms: Record<Permission, boolean | null>, token: string, opts: FlowOptions = {}): string {
  const step = Math.min(Math.max(opts.step ?? config.setupStep ?? 1, 1), 4);
  const choice = config.setupChoice ?? (config.provider === "codex" ? "chatgpt" : config.provider === "demo" ? "" : "other");
  const shortLines: Record<string, string[]> = { chatgpt: shortDisclosure("chatgpt", "codex", config), claude: shortDisclosure("claude", "demo", config) };
  for (const p of PROVIDERS) shortLines[p] = shortDisclosure("other", p, config);
  const fullLines = Object.fromEntries(PROVIDERS.map((p) => [p, disclosure(p, config)]));
  const mode = config.trayMode ?? "dry";
  const otherKind = config.provider === "compatible" ? "local" : KEY_PROVIDERS.includes(config.provider) ? "key" : "demo";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="/favicon.svg" type="image/svg+xml">
<title>Set up Jarvis</title>
<style>${fontFaces(opts.inlineFonts ?? false)}${baseCss()}
main{max-width:720px;margin:0 auto;padding:28px 16px 64px;display:flex;flex-direction:column;gap:26px}
.top{display:flex;align-items:center;gap:10px}
.brand{font-family:var(--display);font-weight:800;font-size:18px;letter-spacing:-0.02em}
.progress{display:grid;grid-template-columns:repeat(4,1fr);gap:1px;background:var(--line);border:1px solid var(--line)}
.progress button{all:unset;cursor:pointer;background:var(--surface);padding:10px 12px;display:flex;flex-direction:column;gap:2px}
.progress button[disabled]{cursor:default}
.progress .k{font-family:var(--mono);font-size:11px;letter-spacing:.12em;text-transform:uppercase;color:var(--steel)}
.progress .t{font-size:13px;font-weight:600;color:var(--steel)}
.progress button.on{background:var(--ink)}
.progress button.on .k,.progress button.on .t{color:var(--surface)}
.progress button.done .t{color:var(--ink)}
section{display:none;flex-direction:column;gap:18px}
section.on{display:flex}
h1{font-size:clamp(30px,5vw,42px)}
.lede{font-size:17px;color:var(--slate)}
.choices{display:flex;flex-direction:column;gap:10px}
.choice{all:unset;box-sizing:border-box;cursor:pointer;background:var(--surface);border:1px solid var(--line);padding:18px 20px;display:flex;gap:16px;align-items:center;width:100%}
.choice:hover{border-color:var(--steel)}
.choice.on{border:2px solid var(--ink);padding:17px 19px}
.choice .name{font-family:var(--display);font-weight:800;font-size:22px;letter-spacing:-0.02em}
.choice .line{font-size:15px;color:var(--slate)}
.choice .body{display:flex;flex-direction:column;gap:2px;flex:1}
.choice .tick{width:22px;height:22px;border:1.5px solid var(--line);display:flex;align-items:center;justify-content:center;color:var(--surface)}
.choice.on .tick{background:var(--ink);border-color:var(--ink)}
.panel{background:var(--surface);border:1px solid var(--line);padding:18px 20px;display:none;flex-direction:column;gap:12px}
.panel.on{display:flex}
.ok{display:flex;align-items:center;gap:8px;color:var(--pos-ink);font-weight:600}
.row{display:grid;grid-template-columns:1fr auto;gap:12px;align-items:start;border-top:1px solid var(--line-2);padding-top:12px}
.row:first-child{border-top:0;padding-top:0}
pre{margin:6px 0 0;font-family:var(--mono);font-size:12px;background:var(--canvas);border:1px solid var(--line);padding:8px 10px;white-space:pre-wrap;word-break:break-all;color:var(--slate)}
.sub{display:flex;flex-direction:column;gap:10px}
.sub label.opt{display:flex;gap:10px;align-items:flex-start;font-size:15px;cursor:pointer}
.sub input[type=radio]{width:auto;margin-top:5px;accent-color:#111}
.fields{display:grid;grid-template-columns:1fr 1fr;gap:10px}
@media(max-width:640px){.fields{grid-template-columns:1fr}}
.field{display:flex;flex-direction:column;gap:6px}
details.how{font-size:14px;color:var(--slate)}
details.how summary{cursor:pointer;color:var(--steel);font-size:13px}
details.how div{margin-top:8px;display:flex;flex-direction:column;gap:6px}
.sends{background:var(--surface);border:1px solid var(--line);padding:6px 20px}
.sends p{padding:12px 0;border-top:1px solid var(--line-2);font-size:16px}
.sends p:first-child{border-top:0}
.check{display:flex;gap:10px;align-items:flex-start;font-size:15px}
.check input{width:auto;margin-top:5px;accent-color:#111}
.perm{background:var(--surface);border:1px solid var(--line);padding:16px 18px;display:grid;grid-template-columns:1fr auto auto;gap:14px;align-items:center}
.state{font-size:14px;font-weight:600;display:flex;align-items:center;gap:6px}
.state.yes{color:var(--pos-ink)}
.state.no{color:var(--steel)}
.actions{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.btn[disabled]{opacity:.4;cursor:default}
.facts{display:grid;grid-template-columns:1fr 1fr;gap:1px;background:var(--line);border:1px solid var(--line)}
@media(max-width:640px){.facts{grid-template-columns:1fr}}
.fact{background:var(--surface);padding:14px 16px;display:flex;flex-direction:column;gap:4px;font-size:15px}
.fact .k{font-family:var(--mono);font-size:12px;font-weight:500}
.note{background:var(--warn-bg);border:1px solid var(--warn-line);color:var(--warn-ink);padding:12px 14px;font-size:15px}
.ask{display:flex;gap:8px}
.ask input{flex:1;font-size:16px;padding:12px 14px}
.msg{border:1px solid;padding:12px 14px;font-size:15px;font-weight:500}
.msg.neg{background:var(--neg-bg);border-color:var(--neg-line);color:var(--neg-ink)}
.msg.pos{background:var(--pos-bg);border-color:var(--pos-line);color:var(--pos-ink)}
.msg.warn{background:var(--warn-bg);border-color:var(--warn-line);color:var(--warn-ink)}
.business{border-top:1px solid var(--line);padding-top:18px;display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between;font-size:14px;color:var(--slate)}
body{--body:-apple-system,system-ui,sans-serif;--display:var(--body);background:var(--canvas);min-height:100vh}
main{padding:24px 30px}.top{padding-bottom:10px}.progress button,.choice,.panel,.btn,.note,.msg,.opt,input,select,.state,.perm{border-radius:13px}
.progress{gap:6px}.choice,.panel{background:var(--surface);border:0;box-shadow:0 4px 18px #11111108}.choice.on{box-shadow:0 0 0 2px var(--ink);background:white}
h1{font-size:32px;font-weight:680;letter-spacing:-1px}.btn{background:var(--ink);color:white;border:0;padding:10px 18px}.btn.secondary{background:var(--line-2);color:var(--slate)}
.fast{display:flex;gap:7px;flex-wrap:wrap;padding:6px 0}.fast button{font:550 14px var(--body);border:0;background:#fff;color:var(--slate);padding:10px 14px;border-radius:12px;cursor:pointer;box-shadow:0 2px 8px #1111110b}
.fast button:hover,.fast button:focus-visible{background:var(--line-2)}
section .choices>.choice{display:none}.choices{gap:0}.panel.on{margin:0;border:0;padding:20px;gap:14px}.progress{background:transparent;border:none}
.fast{display:grid;grid-template-columns:repeat(4,1fr)}.fast button{padding:14px 6px}.fast button.selected{background:var(--ink);color:white}
@media(max-width:560px){.fast{grid-template-columns:repeat(2,1fr)}}.fields{flex-wrap:wrap}.field{min-width:120px}
.launch{padding:18px;background:var(--surface);border-radius:16px;display:grid;gap:14px}.launch .ask .btn{min-width:84px}
.startModes{display:grid;grid-template-columns:1fr 1fr;gap:10px}.startModes .opt{background:var(--surface);border:1px solid var(--line);padding:12px;display:flex;gap:9px}
.startModes .opt:has(input:checked){border-color:var(--ink)}.startModes input{width:auto;accent-color:var(--ink)}
section[data-step="4"]{gap:14px}.launch .muted,.startModes .muted{font-size:13px}
@media(max-width:560px){.startModes{grid-template-columns:1fr}}
</style></head><body><main>
<div class="top">${mark(22)}<span class="brand">Jarvis</span><span class="label">by Ferrata Labs</span></div>
<nav class="progress" aria-label="Setup steps">
${["Which AI", "What it sends", "Your screen", "You're set"].map((t, i) => `<button type="button" data-go="${i + 1}"><span class="k">${i + 1} of 4</span><span class="t">${t}</span></button>`).join("")}
</nav>
<div id="msg" class="msg" role="alert" hidden></div>

<section data-step="1">
<h1>Which AI should Jarvis use?</h1>
<p class="muted">Your model plans each action. ChatGPT uses Codex sign-in and Mac speech. OpenAI and Google API keys also support live voice.</p>
<div class="fast"><button type="button" onclick="pick('chatgpt')">ChatGPT</button><button type="button" onclick="pick('claude')">Claude Desktop</button><button type="button" onclick="quick('anthropic')">Claude API</button><button type="button" onclick="quick('gemini')">Google Gemini</button><button type="button" onclick="quick('openai')">OpenAI</button><button type="button" onclick="quick('openrouter',true)">Grok via OpenRouter</button><button type="button" onclick="quick('local')">Local</button><button type="button" onclick="pick('other')">Other / Demo</button></div>
<div class="choices">
<button type="button" class="choice" data-choice="chatgpt"><span class="tick">${CHECK}</span><span class="body"><span class="name">ChatGPT</span><span class="line">Sign in with your ChatGPT account. No key needed.</span></span></button>
<div class="panel" data-panel="chatgpt">
<label class="field">Codex model (optional)<input id="codexModel" value="${esc(config.models.codex.model)}" placeholder="Use my Codex default"></label>
<div id="gptState" class="state no">Checking your ChatGPT sign-in</div>
<div class="actions"><button type="button" class="btn" id="gptSignIn" onclick="codexLogin()" hidden>Sign in with ChatGPT</button><button type="button" class="btn" id="gptNext" onclick="next1()" hidden>Continue</button></div>
</div>
<button type="button" class="choice" data-choice="claude"><span class="tick">${CHECK}</span><span class="body"><span class="name">Use Jarvis inside Claude</span><span class="line">Use Jarvis from Claude Code or Claude Desktop.</span></span></button>
<div class="panel" data-panel="claude">
<p>Claude drives Jarvis: you ask Claude, and Claude asks Jarvis to look at your screen and act on it. Jarvis still asks you before anything that sends, deletes, pays, submits, posts or approves.</p>
<p class="muted" style="font-size:14px">${esc(CLAUDE_LINE)}</p>
<div id="claudeRows"><p class="muted" style="font-size:14px">Looking for Claude on this Mac.</p></div>
<div class="actions"><button type="button" class="btn" onclick="next1()">Continue</button></div>
</div>
<button type="button" class="choice" data-choice="other"><span class="tick">${CHECK}</span><span class="body"><span class="name">API keys and local models</span><span class="line">An AI on this Mac, your own key for another service, or a demo with no AI.</span></span></button>
<div class="panel" data-panel="other">
<div class="sub">
<label class="opt"><input type="radio" name="other" value="local" ${otherKind === "local" ? "checked" : ""}><span><b>An AI on this Mac</b><br><span class="muted">Ollama or LM Studio. Nothing leaves this Mac.</span></span></label>
<div class="fields" data-for="local"><div class="field"><span class="label">Address</span><input id="localUrl" value="${esc(config.models.compatible.baseUrl ?? "http://127.0.0.1:11434/v1")}" spellcheck="false"></div><div class="field"><span class="label">Model name</span><input id="localModel" value="${esc(config.models.compatible.model)}" spellcheck="false"></div></div>
<label class="opt"><input type="radio" name="other" value="key" ${otherKind === "key" ? "checked" : ""}><span><b>Your own key</b><br><span class="muted">OpenAI, Anthropic, Gemini or OpenRouter.</span></span></label>
<div class="fields" data-for="key"><div class="field"><span class="label">Model ID</span><input id="apiModel" autocomplete="off"></div><div class="field"><span class="label">Service</span><select id="keyProvider" onchange="changeKey()">${KEY_PROVIDERS.map((p) => `<option value="${p}" ${config.provider === p ? "selected" : ""}>${esc(PROVIDER_NAMES[p])}${opts.keysSet?.[p] ? " (key saved)" : ""}</option>`).join("")}</select></div><div class="field"><span class="label">Key</span><input id="keyValue" type="password" autocomplete="off" placeholder="Kept in the macOS keychain"></div></div>
<label class="opt"><input type="radio" name="other" value="demo" ${otherKind === "demo" ? "checked" : ""}><span><b>Demo</b><br><span class="muted">No AI and nothing sent. It understands simple steps only.</span></span></label>
</div>
<div class="actions"><button type="button" class="btn" onclick="next1()">Continue</button></div>
</div>
</div>
<details class="how"><summary>How this works</summary><div>
<p>ChatGPT: Jarvis runs OpenAI's Codex command-line program, which signs in with your ChatGPT account and keeps that sign-in itself. Jarvis never reads it. Each request runs with no saved session, in an empty folder, in Codex's read-only sandbox.</p>
<p>Claude: Jarvis adds itself to Claude Code or Claude Desktop as an MCP server (the standard way apps offer tools to Claude). Claude then calls Jarvis's tools. ${esc(CLAUDE_LINE)}</p>
<p>Something else: any server that speaks OpenAI's API (Ollama, LM Studio, vLLM), or an API key, which is kept in the macOS keychain.</p>
</div></details>
</section>

<section data-step="2">
<h1>What Jarvis sends</h1>
<div class="sends" id="sends"></div>
<label class="check"><input type="checkbox" id="watch" ${config.watchActivity ? "checked" : ""}><span>Keep a private record of my activity on this Mac: which apps and sites (domain only), and active and idle time. Never what I type, window titles or my clipboard.</span></label>
<details class="how"><summary>How this works</summary><div id="sendsFull"></div></details>
<div class="actions"><button type="button" class="btn secondary" onclick="go(1)">Back</button><button type="button" class="btn" id="understand" onclick="do_understand()">I understand</button></div>
</section>

<section data-step="3">
<h1>Let Jarvis see and use your screen</h1>
<p class="lede">Jarvis works in your apps while you keep using your Mac. Two switches in System Settings, for Jarvis. Jarvis checks them here every few seconds.</p>
<div class="perm"><div><p style="font-weight:600">See your screen</p><p class="muted" style="font-size:14px">Screen Recording: so your AI can see the window it is working in, even behind yours. Hidden apps and private windows are left out.</p></div><span class="state no" id="st-screen">Not yet</span><button type="button" class="btn secondary" onclick="allow('screen')">Open Settings</button></div>
<div class="perm"><div><p style="font-weight:600">Use your screen</p><p class="muted" style="font-size:14px">Accessibility: so Jarvis can read and use an app's buttons and fields without your mouse, and notice Esc twice to stop. The first time it uses Mail, Calendar or another app, macOS asks you about that app too.</p></div><span class="state no" id="st-accessibility">Not yet</span><button type="button" class="btn secondary" onclick="allow('accessibility')">Open Settings</button></div>
<p class="muted" style="font-size:14px">In System Settings, turn on Jarvis in the list. macOS applies Screen Recording only after Jarvis restarts.</p>
<div id="restartBox" class="note" hidden style="display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap"><span>Turned it on? Restart Jarvis so macOS applies it. You come back to this step.</span><button type="button" class="btn small" style="padding:8px 14px" onclick="restart()">Restart Jarvis</button></div>
<div id="stuckBox" class="msg neg" hidden style="display:flex;flex-direction:column;gap:8px">
<span>macOS still says it is off, after a restart. This happens when Jarvis was updated: macOS keeps the switch for the old copy. Clear Jarvis's entries, turn Jarvis on again, then restart Jarvis.</span>
<pre id="fix" style="margin:0"></pre>
<span style="font-weight:400">Or, in System Settings, select Jarvis in the list, remove it with the minus button, add it again with the plus button, and restart Jarvis.</span>
<div class="actions"><button type="button" class="btn small" style="padding:8px 14px" onclick="resetPerms()">Clear Jarvis's entries</button><button type="button" class="btn secondary small" style="padding:8px 14px" onclick="restart()">Restart Jarvis</button></div></div>
<div class="actions"><button type="button" class="btn secondary" onclick="go(2)">Back</button><button type="button" class="btn" id="permNext" onclick="go(4)" disabled>Continue</button><button type="button" class="btn secondary" onclick="go(4)">Skip for now</button></div>
<p class="muted" style="font-size:13px">Skipping: Jarvis can still record your activity, but it cannot see or act on your screen until both are on.</p>
</section>

<section data-step="4">
<h1>You're set</h1>
${opts.iconVisible === false ? `<div class="note">${esc(NOTCH_NOTE)}</div>` : ""}
<div class="launch">
<label class="check"><input id="wake" type="checkbox" ${config.wakeWord !== false ? "checked" : ""} onchange="setWake(this.checked)"><span><b>Listen for “Jarvis”</b><br><span class="muted">Say its name, then what you want. Heard on this Mac only: nothing is kept or sent until you say its name. macOS shows its orange microphone dot while it listens.</span></span></label>
<label class="check"><input id="startTalk" type="checkbox"><span><b>Start Talk with Go</b><br><span class="muted">A conversation without the name: everything you say is for Jarvis until you turn Talk off or close the panel. OpenAI Realtime and Gemini Live stream audio to the selected provider.</span></span></label>
<form class="ask" onsubmit="return goAsk(event)"><input id="first" aria-label="Optional first request" placeholder="Optional first request" autocomplete="off"><button class="btn" type="submit">Go</button></form>
</div>
<div class="startModes" role="group" aria-label="Action mode">
<label class="opt"><input type="radio" name="startMode" value="dry" ${mode !== "drive" ? "checked" : ""} onchange="setMode('dry')"><span><b>Start in Dry run</b><br><span class="muted">Preview a plan before acting.</span></span></label>
<label class="opt"><input type="radio" name="startMode" value="drive" ${mode === "drive" ? "checked" : ""} onchange="setMode('drive')"><span><b>Start in Drive</b><br><span class="muted">Take action with approval checks.</span></span></label>
</div>
<details><summary>Shortcuts and voice controls</summary><p>Say “Jarvis, stop” at any time. Hold Control-Option-Space to talk without the name. Tap Control-Option-Space to toggle Talk. Press Esc twice to stop a task. With Mac speech, say “stop listening” to end the voice session.</p></details>
<label class="check"><input type="checkbox" id="dock" ${config.showInDock ? "checked" : ""} onchange="do_dock(this.checked)"><span>Show Jarvis in the Dock</span></label>
<div class="actions"><button type="button" class="btn secondary" onclick="go(1)">Change the AI</button><button type="button" class="btn secondary" onclick="closeWin()">Close</button></div>
<div class="business"><span>${esc(BUSINESS_LINE)}</span><a class="btn secondary small" style="padding:6px 12px;font-size:13px" href="${BUSINESS_URL}" target="_blank" rel="noopener noreferrer">Bring Jarvis to your business</a></div>
</section>
</main>
<script>
var TOKEN=${JSON.stringify(token)};
var SHORT=${JSON.stringify(shortLines).replace(/</g, "\\u003c")};
var FULL=${JSON.stringify(fullLines).replace(/</g, "\\u003c")};
var KEYS=${JSON.stringify(opts.keysSet ?? {})};
var S={step:${step},choice:${JSON.stringify(choice)},reached:${Math.max(step, config.onboarded ? 4 : 1)},gpt:false};
function H(x){var h={'x-jarvis-token':TOKEN,'content-type':'application/json'};return h}
function post(u,b){return fetch(u,{method:'POST',headers:H(),body:JSON.stringify(b||{})}).then(function(r){return r.json()})}
function $(i){return document.getElementById(i)}
function show(kind,text){var m=$('msg');if(!text){m.hidden=true;return}m.className='msg '+kind;m.textContent=text;m.hidden=false;m.scrollIntoView({behavior:'smooth',block:'start'})}
function provider(){if(S.choice==='chatgpt')return'codex';if(S.choice==='claude')return'demo';var k=(document.querySelector('input[name=other]:checked')||{}).value;if(k==='local')return'compatible';if(k==='key')return $('keyProvider').value;return'demo'}
function go(n){S.step=n;if(n>S.reached)S.reached=n;show('',null);
document.querySelectorAll('section').forEach(function(s){s.classList.toggle('on',+s.dataset.step===n)});
document.querySelectorAll('.progress button').forEach(function(b){var k=+b.dataset.go;b.classList.toggle('on',k===n);b.classList.toggle('done',k<S.reached&&k!==n);b.disabled=k>S.reached});
if(n===2)fillSends();if(n===4)setTimeout(function(){$('first').focus()},50);
post('/api/setup/step',{step:n});window.scrollTo(0,0)}
document.querySelectorAll('.progress button').forEach(function(b){b.onclick=function(){go(+b.dataset.go)}});
function pick(c){S.choice=c;document.querySelectorAll('.choice').forEach(function(x){x.classList.toggle('on',x.dataset.choice===c)});
document.querySelectorAll('.panel').forEach(function(p){p.classList.toggle('on',p.dataset.panel===c)});
if(c==='chatgpt')gptStatus();if(c==='claude')claudeRows();show('',null)}
document.querySelectorAll('.choice').forEach(function(x){x.onclick=function(){pick(x.dataset.choice)}});
const models=${JSON.stringify(Object.fromEntries(KEY_PROVIDERS.map(k=>[k, config.models[k as keyof typeof config.models].model]))).replace(/</g,"\\u003c")};
function changeKey(){$('keyValue').value='';$('apiModel').value=models[$('keyProvider').value]||'';$('apiModel').placeholder='Model ID'}
changeKey();
function quick(service,grok){
pick('other');document.querySelector('input[name=other][value="'+(service==='local'?'local':'key')+'"]').checked=true;others();
if(service!=='local'){$('keyProvider').value=service;changeKey();if(grok&&!/^x-ai\\/grok/i.test($('apiModel').value)){$('apiModel').value='';$('apiModel').placeholder='Enter x-ai/grok model ID'}$('apiModel').focus()}else $('localUrl').focus();
}
function others(){var k=(document.querySelector('input[name=other]:checked')||{}).value;document.querySelectorAll('[data-for]').forEach(function(f){f.style.display=f.dataset.for===k?'':'none'})}
document.querySelectorAll('input[name=other]').forEach(function(r){r.onchange=others});others();
function gptStatus(){return fetch('/api/codex/status',{headers:H()}).then(function(r){return r.json()}).then(function(s){
S.gpt=!!s.signedIn;var st=$('gptState');
if(s.signedIn){st.className='state yes';st.innerHTML=${JSON.stringify(CHECK)}+' Signed in as your ChatGPT account'}
else if(s.installed){st.className='state no';st.textContent='Not signed in yet.'}
else{st.className='state no';st.textContent='This needs OpenAI\\u2019s Codex program, which is not on this Mac yet. Install it from github.com/openai/codex, then come back.'}
$('gptSignIn').hidden=s.signedIn||!s.installed;$('gptNext').hidden=!s.signedIn;return s}).catch(function(){})}
var poll=null;
function codexLogin(){post('/api/codex/login').then(function(j){if(!j.ok){show('neg',j.error);return}
show('warn',j.message);clearInterval(poll);var n=0;poll=setInterval(function(){n++;gptStatus().then(function(s){if(s&&s.signedIn){clearInterval(poll);show('pos','Signed in with ChatGPT.')}});if(n>150)clearInterval(poll)},2000)})}
function claudeRows(){fetch('/api/connect/plan?live=1',{headers:H()}).then(function(r){return r.json()}).then(function(j){
var box=$('claudeRows');box.innerHTML='';
(j.plans||[]).filter(function(p){return p.target!=='codex'}).forEach(function(p){var row=document.createElement('div');row.className='row';
var left=document.createElement('div');var t=document.createElement('p');t.style.fontWeight='600';t.textContent=p.name;left.appendChild(t);
var d=document.createElement('p');d.className='muted';d.style.fontSize='14px';d.textContent=p.available?(p.connected?'Connected. Ask Claude to use Jarvis.':'This is what Connect will do:'):'Not on this Mac.';left.appendChild(d);
if(p.available&&!p.connected){var pre=document.createElement('pre');pre.textContent=p.shows;left.appendChild(pre)}
var b=document.createElement('button');b.type='button';
if(!p.available){b.className='btn secondary small';b.textContent='Not found';b.disabled=true}
else if(p.connected){b.className='state yes';b.innerHTML=${JSON.stringify(CHECK)}+' Connected';b.disabled=true;b.style.border='0';b.style.background='none'}
else{b.className='btn small';b.style.padding='8px 14px';b.textContent='Connect';b.onclick=function(){b.disabled=true;b.textContent='Connecting';post('/api/connect',{target:p.target,live:true}).then(function(x){show(x.ok?'pos':'neg',x.message||x.error);claudeRows()})}}
row.appendChild(left);row.appendChild(b);box.appendChild(row)})})}
function next1(){if(!S.choice){show('neg','Choose a provider to continue.');return}
if(S.choice==='chatgpt'&&!S.gpt){show('neg','Sign in with ChatGPT first, or choose another option.');return}
var p=provider();if(['openai','anthropic','gemini','openrouter'].indexOf(p)>=0&&!$('keyValue').value&&!KEYS[p]){show('neg','Paste your key for that service, or choose another option.');$('keyValue').focus();return}
go(2)}
function fillSends(){var p=provider();var lines=S.choice==='chatgpt'?SHORT.chatgpt:S.choice==='claude'?SHORT.claude:SHORT[p];
var b=$('sends');b.innerHTML='';(lines||[]).forEach(function(l){var e=document.createElement('p');e.textContent=l;b.appendChild(e)});
var f=$('sendsFull');f.innerHTML='';(FULL[S.choice==='chatgpt'?'codex':p]||[]).forEach(function(l){var e=document.createElement('p');e.textContent=l.trim();f.appendChild(e)})}
function do_understand(){var p=provider();var btn=$('understand');btn.disabled=true;
var body={choice:S.choice,provider:p,accept:true,watch:$('watch').checked};
if(p==='codex')body.model=$('codexModel').value;
if(p==='compatible'){body.baseUrl=$('localUrl').value;body.model=$('localModel').value}
if(['openai','anthropic','gemini','openrouter'].indexOf(p)>=0){body.key=$('keyValue').value;body.model=$('apiModel').value.trim();if(!body.model){btn.disabled=false;go(1);show('neg','Enter the model ID for your provider.');return}}
post('/api/setup',body).then(function(j){btn.disabled=false;$('keyValue').value='';if(!j.ok){show('neg',j.error||'Not saved.');return}go(3);perms()}).catch(function(){btn.disabled=false;show('neg','Jarvis did not answer. Is it still running?')})}
function perms(){return fetch('/api/permissions',{headers:H()}).then(function(r){return r.json()}).then(function(p){
['screen','accessibility'].forEach(function(k){var e=$('st-'+k);if(p[k]){e.className='state yes';e.innerHTML=${JSON.stringify(CHECK)}+' On'}else{e.className='state no';e.textContent='Not yet'}});
var all=p.screen&&p.accessibility;$('permNext').disabled=!all;
if(all){$('restartBox').hidden=true;$('stuckBox').hidden=true}else{if(S.clicked)$('restartBox').hidden=false;if(p.restarts>0){$('stuckBox').hidden=false;$('restartBox').hidden=true;$('fix').textContent=(p.fix||[]).join('\\n')}}}).catch(function(){})}
function restart(){post('/api/restart').then(function(j){if(j&&!j.ok)show('neg',j.error);else show('warn','Restarting Jarvis. This window comes back in a moment.')})}
function resetPerms(){post('/api/permissions/reset').then(function(j){show(j.ok?'warn':'neg',j.message);location.href=${JSON.stringify(PANES.screen)}})}
setInterval(function(){if(S.step===3)perms()},3000);
function allow(k){S.clicked=true;$('restartBox').hidden=false;post('/api/permissions/request',{what:k}).finally(function(){location.href=k==='screen'?${JSON.stringify(PANES.screen)}:${JSON.stringify(PANES.accessibility)}})}
function setWake(on){post('/api/wake',{on:on})}
function setMode(m){post('/api/mode',{mode:m})}
function do_dock(on){post('/api/dock',{on:on})}
function closeWin(){post('/api/setup/step',{step:4});try{window.webkit.messageHandlers.jarvis.postMessage('close')}catch(e){window.close()}}
function goAsk(e){
e.preventDefault();var btn=e.currentTarget.querySelector('button');if(btn.disabled)return false;btn.disabled=true;
post('/api/ask',{launch:true,talk:$('startTalk').checked,text:$('first').value.trim()}).then(function(j){
 if(!j.ok){btn.disabled=false;show('neg',j.error||'Jarvis could not start.')}
}).catch(function(){btn.disabled=false;show('neg','Jarvis could not open the panel. Try again.')});return false}
document.querySelectorAll('.fast button').forEach(function(b){b.addEventListener('click',function(){document.querySelectorAll('.fast button').forEach(function(x){x.classList.toggle('selected',x===b)})})});
if(S.choice){pick(S.choice);var selected=S.choice==='chatgpt'?0:S.choice==='claude'?1:({anthropic:2,gemini:3,openai:4,openrouter:5,compatible:6}[${JSON.stringify(config.provider)}]??7);document.querySelectorAll('.fast button')[selected].classList.add('selected')}go(S.step);if(S.step===3)perms();
</script>
</body></html>`;
}
