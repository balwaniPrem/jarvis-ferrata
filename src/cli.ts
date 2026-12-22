/**
 * The `jarvis` command. Dry run is the default: nothing on the screen changes unless --live is given.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { stdin, stdout } from "node:process";
import { spawn } from "node:child_process";
import { toCsv, toJson } from "./activity/export.ts";
import { reportFor, summary } from "./activity/report.ts";
import { dayOf } from "./activity/store.ts";
import { ActivityWatcher } from "./activity/watcher.ts";
import type { Asker } from "./agent/act.ts";
import type { Mode } from "./agent/gate.ts";
import { runTask, type LoopEvent } from "./agent/loop.ts";
import { saveConfig } from "./config.ts";
import { acceptDisclosure, context, modelFor, NeedsDisclosure, type Ctx } from "./context.ts";
import { startDashboard } from "./dashboard/server.ts";
import { disclosure, hasAccepted } from "./disclosure.ts";
import { PROVIDER_NAMES, needsKey, parseModelSpec } from "./models/index.ts";
import { transcribe } from "./models/speech.ts";
import { PROVIDERS, type ProviderId } from "./models/types.ts";
import { McpServer, serveStdio } from "./mcp/server.ts";
import { McpHub, readServers } from "./mcp/client.ts";
import { VOICE_ID } from "./voice/speak.ts";
import { dataDir, helperPath } from "./paths.ts";
import { managedPolicyPath } from "./paths.ts";
import { listRecordings, readRecording, startRecording, taskFromRecording } from "./teach/teach.ts";
import { BUSINESS_LINE, BUSINESS_URL } from "./ui/theme.ts";
import { runAgentMode } from "./tray-agent.ts";
import { installReleaseOnExit } from "./agent/release.ts";
import { VERSION } from "./version.ts";
import { askAgent, runningAgent } from "./running.ts";
import type { Config } from "./config.ts";

/** "model gpt-x", or for Codex with none set, "Codex's default model". */
export function modelLabel(p: ProviderId, config: Config): string {
  if (p === "demo") return "";
  const m = config.models[p].model;
  return m ? `model ${m}` : p === "codex" ? "Codex's default model" : "no model set";
}
import { childPath, codexStatus } from "./models/codex.ts";
import { connect, jarvisCommand, plan, TARGETS, type Target } from "./connect.ts";
import { CLAUDE_LINE } from "./ui/onboarding.ts";

const HELP = `Jarvis ${VERSION}, by Ferrata Labs: a desktop agent that works with the model you choose.

Tasks (dry run unless you add --live)
  jarvis run "<task>" [--live] [--guide] [--model provider[:model]] [--max-steps N]
  jarvis talk [--live]                     speak a task (push to talk in the terminal), then run it
  jarvis teach record <name> [--capture-text]   show it once (preview); Esc twice ends the recording
  jarvis teach replay <name> [--input <text>]... [--live]
  jarvis teach list

Your model
  jarvis login chatgpt                     sign in with your ChatGPT plan, through the Codex CLI (no API key)
  jarvis connect [claude-code|codex|claude-desktop] [--live]
                                           use Jarvis from Claude, ChatGPT or Codex over MCP (shows each change, asks first)
  jarvis model                             which provider and model are in use
  jarvis model use <provider>[:<model id>] codex, compatible, openai, anthropic, gemini, openrouter or demo
  jarvis model key <provider>              save an API key in the system keychain (read from the terminal, never shown)
  jarvis model forget <provider>           remove a saved key
  jarvis model url <provider> <address>    the server address for compatible or openrouter
  jarvis disclose [<provider>] [--accept]  what is sent to the provider, in plain words

Voice
  jarvis voice                             which voice speaks the replies
  jarvis voice use mac|openai:<voice>|custom
  jarvis voice custom <address> <voice> [--model <id>]
                                           a text-to-speech server of your own (OpenAI's /audio/speech shape)

Activity (on this computer only)
  jarvis watch                             record activity while this runs
  jarvis today [--date YYYY-MM-DD]         the day in plain words
  jarvis dashboard [--port N]              the dashboard on 127.0.0.1
  jarvis export [--format csv|json] [--from D] [--to D] [--out file]

Other
  jarvis setup                             set up in a window (opens the onboarding page)
  jarvis mcp [--live]                      an MCP server on standard input and output
  jarvis doctor                            what works on this computer, and what does not, in plain words
  jarvis policy                            the policy in force and where it came from
  jarvis business                          bring Jarvis to your business
  jarvis version

Anthropic does not offer Claude sign-in to other apps: to use a Claude plan, connect Claude to Jarvis (jarvis connect).

Stopping: Esc twice stops everything. On a Mac, Jarvis works in the background while you keep
using it, and asks each time a step needs your own mouse and keyboard. On Windows and Linux, a step that uses them is
paused when you touch them.`;

type Args = { _: string[]; flags: Map<string, string | true>; multi: Map<string, string[]> };
export function parseArgs(argv: string[]): Args {
  const a: Args = { _: [], flags: new Map(), multi: new Map() };
  const takesValue = new Set(["--model", "--max-steps", "--date", "--port", "--format", "--from", "--to", "--out", "--input"]);
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i]!;
    if (x.startsWith("--")) {
      if (takesValue.has(x) && i + 1 < argv.length) {
        const v = argv[++i]!;
        a.flags.set(x, v);
        a.multi.set(x, [...(a.multi.get(x) ?? []), v]);
      } else a.flags.set(x, true);
    } else a._.push(x);
  }
  return a;
}

const say = (s = "") => stdout.write(`${s}\n`);
const isTty = () => !!stdin.isTTY && !!stdout.isTTY;

function prompt(q: string): Promise<string | null> {
  if (!isTty()) return Promise.resolve(null);
  const rl = createInterface({ input: stdin, output: stdout });
  return new Promise((r) => rl.question(q, (ans) => { rl.close(); r(ans); }));
}

/** Read a secret from the terminal without echoing it, or from standard input when piped. */
async function readSecret(q: string): Promise<string> {
  if (!stdin.isTTY) { let s = ""; for await (const c of stdin) s += c; return s.trim(); }
  stdout.write(q);
  return new Promise((resolve) => {
    let s = "";
    stdin.setRawMode(true);
    stdin.resume();
    const on = (b: Buffer) => {
      for (const ch of b.toString("utf8")) {
        if (ch === "\r" || ch === "\n") { stdin.setRawMode(false); stdin.pause(); stdin.off("data", on); stdout.write("\n"); return resolve(s.trim()); }
        if (ch === "\u0003") { stdin.setRawMode(false); stdout.write("\n"); process.exit(130); }
        if (ch === "\u007f") s = s.slice(0, -1); else s += ch;
      }
    };
    stdin.on("data", on);
  });
}

/** The person answers in a window of Jarvis's own; at a terminal without one, there. Elsewhere the answer is no. */
function cliAsker(ctx: Ctx): Asker {
  return async (req) => {
    const r = await ctx.platform.confirm(req);
    if (r !== null) return r;
    const a = await prompt(`\n${req.title}\n  ${req.action}${req.details ? `\n${req.details.replace(/^/gm, "    ")}` : ""}\n  ${req.reason}\nAllow once? Type yes to allow: `);
    return a?.trim().toLowerCase() === "yes";
  };
}

function printEvent(e: LoopEvent, mode: Mode) {
  switch (e.t) {
    case "look": say(`\nLook ${e.step}: ${e.app ?? "unknown app"} in front; ${e.picture ? "a picture" : "no picture"}, ${e.elements} elements.${e.notes.map((n) => `\n  ${n}`).join("")}`); break;
    case "plan": say(`${mode === "dry" ? "Plan" : "Next"}: ${e.lines.length} command${e.lines.length === 1 ? "" : "s"}.${e.ignored.map((i) => `\n  ignored: ${i.line} (${i.why})`).join("")}`); break;
    case "command": {
      const d = mode === "dry" ? (e.decision === "ask" ? "would ask you first" : e.decision === "deny" ? "refused" : "would run") : `${e.decision}, ${e.outcome}`;
      say(`  ${e.what ?? e.command}: ${d}${e.decision !== "allow" || e.outcome === "failed" ? `. ${e.text}` : ""}`);
      break;
    }
    case "note": say(`  ${e.text}`); break;
    case "say": say(`Jarvis: ${e.text}`); break;
    case "paused": say(`Paused: ${e.why}.`); break;
    case "resumed": say("Going on."); break;
    case "end": say(`\n${e.status === "planned" && mode === "dry" ? "Dry run: nothing was done." : ""} ${e.summary}`.trim()); break;
  }
}

/** Show the disclosure and take a yes at the terminal. False when it was not accepted. */
async function settleDisclosure(ctx: Ctx, e: NeedsDisclosure, provider: ProviderId): Promise<boolean> {
  say(e.lines.join("\n"));
  const a = await prompt("\nType yes if you have read this and want to continue: ");
  if (a?.trim().toLowerCase() !== "yes") {
    say(isTty() ? "Not accepted. Nothing was sent." : `Nothing was sent. Read the above, then run: jarvis disclose ${provider} --accept`);
    return false;
  }
  acceptDisclosure(ctx, provider);
  return true;
}

async function runCommand(ctx: Ctx, task: string, args: Args, extra: { context?: string } = {}): Promise<number> {
  const live = args.flags.has("--live");
  const mode: Mode = args.flags.has("--guide") ? "guide" : live ? "drive" : "dry";
  const spec = (args.flags.get("--model") as string | undefined) ?? null;
  let model;
  try { model = await modelFor(ctx, spec); } catch (e) {
    if (e instanceof NeedsDisclosure) {
      const provider = spec ? parseModelSpec(spec).provider : ctx.config.provider;
      if (!(await settleDisclosure(ctx, e, provider))) return 2;
      model = await modelFor(ctx, spec);
    } else { say((e as Error).message); return 2; }
  }
  if (ctx.platform.preview) say(`Note: ${ctx.platform.name} support is a preview and has not been run on a real machine yet.`);
  say(`${mode === "dry" ? "Dry run" : mode === "guide" ? "Guide" : "Live"} with ${PROVIDER_NAMES[model.provider]}${model.provider === "demo" ? "" : ` (${model.model})`}.${mode === "drive" ? ctx.platform.background ? " Jarvis works in the background: keep using your computer. Esc twice stops." : " Esc twice stops; touching the mouse or keyboard pauses." : mode === "dry" ? " Nothing on the screen changes. Add --live to act." : ""}`);
  const stop = { stopped: false };
  process.once("SIGINT", () => { stop.stopped = true; say("\nStopping."); });
  const servers = readServers();
  const mcp = new McpHub(servers.servers, servers.problem);
  const r = await runTask({
    mcp, task, mode, model, platform: ctx.platform, policy: ctx.policy, store: ctx.store, ask: cliAsker(ctx), stopSignal: stop,
    maxSteps: Number(args.flags.get("--max-steps")) || ctx.config.maxSteps, context: extra.context,
    answer: async (q) => { say(`\nJarvis asks: ${q}`); const a = await prompt("Your answer (empty to stop): "); return a && a.trim() ? a.trim() : null; },
    report: (e) => printEvent(e, mode),
  }).finally(() => mcp.close());
  return r.status === "failed" || r.status === "refused" ? 1 : 0;
}

async function doctor(ctx: Ctx): Promise<number> {
  say(`Jarvis ${VERSION} on ${ctx.platform.name}${ctx.platform.preview ? " (preview: not yet run on a real machine)" : ""}, Node ${process.versions.node}.`);
  say(`Data folder: ${dataDir()}`);
  if (ctx.platform.name === "macos") say(helperPath() ? `Helper: ${helperPath()}` : "Helper: missing. From the source tree, run: npm run build:helper");
  const who = process.env.JARVIS_AGENT ? "Jarvis.app" : process.env.TERM_PROGRAM === "Apple_Terminal" ? "Terminal" : process.env.TERM_PROGRAM === "iTerm.app" ? "iTerm" : process.env.TERM_PROGRAM === "vscode" ? "VS Code's terminal" : process.env.TERM_PROGRAM ? process.env.TERM_PROGRAM : "this terminal";
  say(`\nWhat ${who} is allowed (macOS grants these per app, so this is for ${who}, the app you ran this command from):`);
  for (const c of await ctx.platform.capabilities()) say(`  ${c.available ? "yes" : "no "}  ${c.detail}`);
  const running = await runningAgent();
  if (running) {
    const p = await askAgent<{ screen: boolean; accessibility: boolean }>(running, "/api/permissions");
    say("\nWhat Jarvis.app is allowed (the menu bar app, running now):");
    say(p ? `  ${p.screen ? "yes" : "no "}  Screen Recording\n  ${p.accessibility ? "yes" : "no "}  Accessibility` : "  It did not answer.");
    if (p && !(p.screen && p.accessibility)) say("  Open Jarvis from Applications: its window has a button for each, straight to System Settings.");
  } else if (process.platform === "darwin") say("\nJarvis.app is not running, so its own permissions were not checked. Open it from Applications.");
  say("\nYour model:");
  const p = ctx.config.provider;
  say(`  ${PROVIDER_NAMES[p]}${p === "demo" ? "" : `, ${modelLabel(p, ctx.config)}`}`);
  const cx = await codexStatus();
  say(`  Sign in with ChatGPT (Codex): ${cx.detail}`);
  if (needsKey(p)) say(`  API key: ${(await ctx.secrets.get(p).catch(() => null)) ? `saved in ${ctx.secrets.where}` : `not set (jarvis model key ${p})`}`);
  say(`  What is sent: ${hasAccepted(p, ctx.config) ? "read and accepted" : `not read yet (jarvis disclose ${p})`}`);
  say(`  Voice: ${ctx.config.speech.provider === "none" ? "off (typing works)" : ctx.config.speech.provider}`);
  const servers = readServers();
  if (servers.problem) say(`  MCP servers: ${servers.problem}`);
  else if (Object.keys(servers.servers).length) say(`  MCP servers connected to Jarvis: ${Object.keys(servers.servers).join(", ")}`);
  say("\nPolicy:");
  say(`  From: ${ctx.policy.sources.join(", ")}`);
  say(`  Always waits for you: ${ctx.policy.alwaysWait.join(", ")}`);
  say(`  Allowed apps: ${ctx.policy.allowedApps ? ctx.policy.allowedApps.join(", ") : "any"}`);
  say(`  Hidden from capture: ${ctx.policy.hiddenApps.join(", ")}`);
  say(`  Allowed commands: ${ctx.policy.allowedCommands.map((c) => c.name).join(", ") || "none"}`);
  const today = reportFor(ctx.store, dayOf(new Date()));
  say(`\nActivity today: ${today.timeline.length} spans recorded, ${Math.round(today.activeSeconds / 60)} active minutes.`);
  say("Jarvis makes no network call to Ferrata Labs. Model calls go only to the provider you chose.");
  return 0;
}

function openUrl(url: string) {
  const cmd = process.platform === "darwin" ? "/usr/bin/open" : process.platform === "win32" ? "explorer.exe" : "xdg-open";
  spawn(cmd, [url], { stdio: "ignore", detached: true }).on("error", () => {}).unref();
}

export async function main(argv: string[]): Promise<number> {
  const args = parseArgs(argv);
  const [cmd, ...rest] = args._;
  if (!cmd || cmd === "help" || args.flags.has("--help")) { say(HELP); return 0; }
  if (cmd === "version" || args.flags.has("--version")) { say(VERSION); return 0; }
  if (cmd === "business") { say(`Bring Jarvis to your business: ${BUSINESS_URL}\n${BUSINESS_LINE}`); return 0; }
  if (cmd === "agent") return runAgentMode();

  const ctx = await context();
  // Whatever happens, nothing Jarvis pressed stays pressed. Ctrl-C stops a task gently here; the task's end releases.
  if (cmd === "run" || cmd === "mcp" || cmd === "teach" || cmd === "replay") installReleaseOnExit(ctx.platform, { signals: ["SIGTERM", "SIGHUP"] });
  switch (cmd) {
    case "run":
    case "plan": {
      const task = rest.join(" ").trim();
      if (!task) { say('Give a task, for example: jarvis run "open TextEdit, then type hello"'); return 2; }
      if (cmd === "plan") args.flags.delete("--live");
      return runCommand(ctx, task, args);
    }
    case "doctor":
    case "status": return doctor(ctx);
    case "policy": {
      say(JSON.stringify({ ...ctx.policy, managedPolicyPath: managedPolicyPath() }, null, 2));
      return 0;
    }
    case "disclose": {
      const p = (rest[0] as ProviderId | undefined) ?? ctx.config.provider;
      if (!PROVIDERS.includes(p)) { say("Choose openai, anthropic, gemini, openrouter, compatible or demo."); return 2; }
      say(disclosure(p, ctx.config).join("\n"));
      if (args.flags.has("--accept")) { acceptDisclosure(ctx, p); say("\nRecorded: you have read what is sent."); }
      return 0;
    }
    case "model": {
      const sub = rest[0];
      if (!sub) { const p = ctx.config.provider; say(`${PROVIDER_NAMES[p]}${p === "demo" ? "" : `, ${modelLabel(p, ctx.config)}${ctx.config.models[p].baseUrl ? ` at ${ctx.config.models[p].baseUrl}` : ""}`}`); return 0; }
      if (sub === "use") {
        const { provider, model } = parseModelSpec(rest[1] ?? "");
        ctx.config.provider = provider;
        if (model && provider !== "demo") ctx.config.models[provider].model = model;
        saveConfig(ctx.config);
        say(`Using ${PROVIDER_NAMES[provider]}${provider === "demo" ? "" : `, ${modelLabel(provider, ctx.config)}`}.`);
        if (!hasAccepted(provider, ctx.config)) say(`Before the first task, read what is sent: jarvis disclose ${provider}`);
        return 0;
      }
      if (sub === "key" || sub === "forget") {
        const p = rest[1] as ProviderId;
        if (!PROVIDERS.includes(p) || p === "demo" || p === "codex") { say(p === "codex" ? "Codex keeps its own sign-in: run jarvis login chatgpt." : "Choose openai, anthropic, gemini, openrouter or compatible."); return 2; }
        if (sub === "forget") { await ctx.secrets.delete(p); say(`Removed the ${p} key from ${ctx.secrets.where}.`); return 0; }
        const key = await readSecret(`API key for ${PROVIDER_NAMES[p]} (not shown): `);
        if (!key) { say("No key given. Nothing saved."); return 2; }
        try { await ctx.secrets.set(p, key); } catch (e) { say((e as Error).message); return 2; }
        say(`Saved in ${ctx.secrets.where}.`);
        return 0;
      }
      if (sub === "url") {
        const p = rest[1] as ProviderId;
        if (p !== "compatible" && p !== "openrouter") { say("Only compatible and openrouter take a server address."); return 2; }
        try { const u = new URL(rest[2] ?? ""); ctx.config.models[p].baseUrl = u.toString().replace(/\/+$/, ""); } catch { say("That is not a web address."); return 2; }
        saveConfig(ctx.config);
        say(`${p} at ${ctx.config.models[p].baseUrl}. What is sent there will be shown again before the next task.`);
        return 0;
      }
      say(HELP); return 2;
    }
    case "voice": {
      const sub = rest[0];
      if (!sub) { say(ctx.config.voiceOut ? `Replies are spoken by ${ctx.config.voiceOut === "custom" ? `your custom voice (${ctx.config.customVoice?.voice})` : `OpenAI (${ctx.config.voiceOut.slice(7)})`}. Their words go to that server.` : "Replies are spoken by this Mac's own voice. Choose which one in the menu, under Jarvis's voice."); return 0; }
      if (sub === "use") {
        const id = rest[1] === "mac" ? "" : rest[1] ?? "?";
        if (id && !VOICE_ID.test(id)) { say("Choose mac, openai:<voice> (for example openai:ballad) or custom."); return 2; }
        ctx.config.voiceOut = id; saveConfig(ctx.config);
        say(id ? "Saved. The words of each reply go to that voice's server. Restart Jarvis to use it." : "Saved: this Mac's own voice. Restart Jarvis to use it.");
        return 0;
      }
      if (sub === "custom") {
        try { const u = new URL(rest[1] ?? ""); if (!/^https?:$/.test(u.protocol) || !rest[2]) throw new Error(); ctx.config.customVoice = { baseUrl: u.toString().replace(/\/+$/, ""), voice: rest[2], model: (args.flags.get("--model") as string | undefined) ?? "tts-1" }; } catch { say("Usage: jarvis voice custom <address> <voice> [--model <id>]"); return 2; }
        ctx.config.voiceOut = "custom"; saveConfig(ctx.config);
        say("Saved. Only use a voice you have the right to use. Restart Jarvis to use it.");
        return 0;
      }
      say(HELP); return 2;
    }
    case "watch": {
      if (!ctx.policy.activity.enabled) { say("Activity recording is off by your policy."); return 2; }
      const w = new ActivityWatcher(ctx.platform, ctx.store, ctx.policy);
      w.start();
      say("Recording activity on this computer: the app in front, the site's domain in a supported browser, active and idle time. Never what you type, window titles or your clipboard. Ctrl-C to stop.");
      await new Promise<void>((r) => process.once("SIGINT", () => r()));
      w.stop();
      say("\nStopped. See it with: jarvis today, or jarvis dashboard");
      return 0;
    }
    case "today": {
      const date = (args.flags.get("--date") as string | undefined) ?? dayOf(new Date());
      say(summary(reportFor(ctx.store, date)).join("\n"));
      return 0;
    }
    case "export": {
      const from = (args.flags.get("--from") as string | undefined) ?? dayOf(new Date());
      const to = (args.flags.get("--to") as string | undefined) ?? from;
      const fmt = (args.flags.get("--format") as string | undefined) ?? "csv";
      const body = fmt === "json" ? toJson(ctx.store, from, to) : toCsv(ctx.store, from, to);
      const out = args.flags.get("--out") as string | undefined;
      if (out) { writeFileSync(out, body, { mode: 0o600 }); say(`Written to ${out}.`); } else stdout.write(body);
      return 0;
    }
    case "dashboard":
    case "setup": {
      // The menu bar app is running: ask it, never start a second server.
      const running = await runningAgent();
      if (running) {
        if (cmd === "setup") {
          const ok = await askAgent<{ ok: boolean }>(running, "/api/open", { what: "setup" });
          say(ok?.ok ? "Jarvis is running: its setup window is open now." : "Jarvis is running but did not answer. Quit it from its menu and open it again.");
          return ok?.ok ? 0 : 1;
        }
        say(`Jarvis is running. Dashboard: ${running.url}`);
        if (!args.flags.has("--no-open")) openUrl(running.url);
        return 0;
      }
      // Installed but not running: open the app, which shows its window itself.
      if (cmd === "setup" && process.platform === "darwin" && existsSync("/Applications/Jarvis.app") && !args.flags.has("--here")) {
        spawn("/usr/bin/open", ["-b", "ai.ferratalabs.jarvis"], { stdio: "ignore", detached: true }).on("error", () => {}).unref();
        say("Opening Jarvis: its setup window appears in a moment.");
        return 0;
      }
      const port = Number(args.flags.get("--port")) || ctx.config.dashboardPort;
      const d = await startDashboard({ store: ctx.store, platform: ctx.platform, secrets: ctx.secrets, port }).catch(() => startDashboard({ store: ctx.store, platform: ctx.platform, secrets: ctx.secrets, port: 0 }));
      const url = cmd === "setup" ? `${d.url}onboarding?t=${d.token}` : d.url;
      say(`${cmd === "setup" ? "Setup" : "Dashboard"}: ${url}\nJarvis's menu bar app is not running, so this terminal serves the page on 127.0.0.1 until you press Ctrl-C.`);
      if (!args.flags.has("--no-open")) openUrl(url);
      await new Promise<void>((r) => process.once("SIGINT", () => r()));
      d.server.close();
      return 0;
    }
    case "mcp": {
      const server = new McpServer({ platform: ctx.platform, policy: ctx.policy, store: ctx.store, live: args.flags.has("--live"), maxSteps: ctx.config.maxSteps, model: () => modelFor(ctx, (args.flags.get("--model") as string | undefined) ?? null) });
      await serveStdio(server);
      return 0;
    }
    case "login": {
      if (rest[0] !== "chatgpt") { say("Usage: jarvis login chatgpt\nAnthropic does not offer Claude sign-in to other apps; to use a Claude plan, run: jarvis connect"); return 2; }
      const st = await codexStatus();
      if (!st.installed || !st.path) { say(st.detail); return 2; }
      if (!st.signedIn) {
        say("Codex opens your browser for ChatGPT sign-in. Codex keeps its own sign-in; Jarvis never reads it.");
        await new Promise<void>((res) => spawn(st.path!, ["login"], { stdio: "inherit", env: { ...process.env, ...childPath(st.path!) } }).on("exit", () => res()).on("error", () => res()));
      }
      const after = await codexStatus();
      say(after.detail);
      if (!after.signedIn) return 2;
      ctx.config.provider = "codex";
      saveConfig(ctx.config);
      say(hasAccepted("codex", ctx.config) ? "Jarvis now thinks with ChatGPT, through Codex." : "Jarvis now thinks with ChatGPT, through Codex. Before the first task, it shows what is sent: jarvis disclose codex");
      return 0;
    }
    case "connect": {
      const live = args.flags.has("--live");
      const want = rest[0] as Target | undefined;
      if (want && !TARGETS.includes(want)) { say("Choose claude-code, codex or claude-desktop."); return 2; }
      const plans = (await plan({ jarvis: jarvisCommand(), live })).filter((x) => !want || x.target === want);
      say(`Use Jarvis from your own assistant, over MCP. ${live ? "It may act" : "Dry run: it plans only (add --live to let it act)"}; every action passes Jarvis's gate.\n${CLAUDE_LINE}\n`);
      let code = 0;
      for (const x of plans) {
        say(`${x.name}: ${x.detail}`);
        if (!x.available || x.connected) { say(""); continue; }
        say(`  ${x.shows.split("\n").join("\n  ")}`);
        const a = args.flags.has("--yes") ? "yes" : await prompt("  Do this now? Type yes: ");
        if (a?.trim().toLowerCase() !== "yes") { say("  Skipped.\n"); continue; }
        const r = await connect(x.target, { jarvis: jarvisCommand(), live });
        say(`  ${r.message}\n`);
        if (!r.ok) code = 1;
      }
      return code;
    }
    case "talk": {
      const helper = helperPath();
      if (ctx.platform.name !== "macos" || !helper) { say("Push to talk in the terminal needs the macOS helper. Type your task instead: jarvis run \"...\""); return 2; }
      if (ctx.config.speech.provider === "none") { say("Voice is off. Choose a speech provider in: jarvis setup"); return 2; }
      const { mkdtempSync } = await import("node:fs");
      const { tmpdir } = await import("node:os");
      const { join } = await import("node:path");
      const dir = mkdtempSync(join(tmpdir(), "jarvis-voice-"));
      const file = join(dir, "voice.wav");
      try {
        say("Listening. Press Enter when you are done.");
        const child = spawn(helper, ["listen", "--out", file, "--max-seconds", "30"], { stdio: ["pipe", "ignore", "ignore"] });
        await prompt("");
        child.stdin.end();
        await new Promise((r) => child.on("exit", r));
        if (!existsSync(file)) { say("Nothing was recorded (is the microphone allowed?)."); return 2; }
        const text = await transcribe(readFileSync(file), "audio/wav", ctx.config, ctx.secrets);
        say(`You said: ${text}`);
        if (!text) return 2;
        return runCommand(ctx, text, args);
      } finally { rmSync(dir, { recursive: true, force: true }); }
    }
    case "teach": {
      const sub = rest[0];
      if (sub === "list") {
        const list = listRecordings(ctx.store);
        say(list.length ? list.map((r) => `${r.name}: ${r.steps} steps${r.captureText ? ", typed text captured" : ""}`).join("\n") : "No recordings yet.");
        return 0;
      }
      if (sub === "record") {
        const name = rest[1] ?? "";
        const captureText = args.flags.has("--capture-text");
        say(captureText
          ? "Recording, WITH typed text captured for this recording only (never in a password field). Do the task now. Esc twice ends it."
          : "Recording which app, which button or field, and which action, from accessibility. What you type is not recorded, only how many characters. Do the task now. Esc twice ends it.");
        const rec = await startRecording(name, ctx.platform, ctx.store, { captureText, onTurn: (t) => say(`  ${t.summary}`) });
        process.once("SIGINT", () => rec.stop());
        const n = await rec.done;
        say(`Saved "${name}" with ${n} turns. Replay it with: jarvis teach replay ${name} [--input "<text>"]...`);
        return 0;
      }
      if (sub === "replay") {
        const turns = readRecording(ctx.store, rest[1] ?? "");
        const { task, context: c, missing } = taskFromRecording(turns, args.multi.get("--input") ?? []);
        if (missing) say(`${missing} typed step${missing === 1 ? "" : "s"} had nothing recorded and no new input: Jarvis will ask.`);
        say(`Replaying as: ${task}`);
        return runCommand(ctx, task, args, { context: c });
      }
      say(HELP); return 2;
    }
    default:
      say(`"${cmd}" is not a command.\n\n${HELP}`);
      return 2;
  }
}
