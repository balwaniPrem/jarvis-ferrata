/**
 * `jarvis agent`: the side of Jarvis the menu bar (or tray) app runs, talking one JSON line at a time over standard
 * input and output. Nothing else can reach it, apart from the 127.0.0.1 pages it serves to its own windows.
 *
 * App to agent (c): hello, open {iconVisible}, ask {text, heard}, partial {text}, listening {on}, voice {path},
 *   voice-error {message}, heard-nothing, panel, session {on, engine}, speaking {on}, barge-in, stop, mode {mode},
 *   watch {on}, dock {on}, rt-start, rt-audio {data}, rt-stop, eval-result {id, result}, state-result {id, ...},
 *   dashboard, setup, quit.
 * Agent to app (t): status {...}, panel {url}, open {url, window, step}, panel-close, speak {text}, stop-speaking,
 *   rt-play {data}, rt-flush, restart, eval {id, target, js}, voice-file {path}, session-set {on, mic}, state {id},
 *   bye.
 *
 * One window at a time: setup while something is missing, otherwise the Jarvis panel. Every question and every "yes"
 * is asked in the panel.
 */
import { execFile } from "node:child_process";
import { installReleaseOnExit, releaseQuietly } from "./agent/release.ts";
import { readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { ActivityWatcher } from "./activity/watcher.ts";
import { act, type Asker } from "./agent/act.ts";
import { describe, parseLine, ACTING } from "./agent/commands.ts";
import type { Mode } from "./agent/gate.ts";
import { runTask } from "./agent/loop.ts";
import { observe } from "./agent/observe.ts";
import { looseOpen } from "./agent/own.ts";
import { observationText } from "./agent/prompt.ts";
import { loadConfig, saveConfig } from "./config.ts";
import { context, modelFor, NeedsDisclosure, type Ctx } from "./context.ts";
import { startDashboard } from "./dashboard/server.ts";
import { hasAccepted } from "./disclosure.ts";
import { transcribe } from "./models/speech.ts";
import { bump, emptyPanel, stepState, type PanelState } from "./panel.ts";
import { dataDir, helperPath } from "./paths.ts";
import type { ConfirmRequest } from "./platform/types.ts";
import { voiceControl } from "./voice/controls.ts";
import { Conversation } from "./agent/conversation.ts";
import { BUSINESS_URL } from "./ui/theme.ts";
import { GeminiLive, OpenAIRealtime, voiceLabel, type RealtimeVoice, type ToolCall } from "./voice/realtime.ts";

type Working = { guidance: string[]; task: string; stop: { stopped: boolean } };
type State = "idle" | "watching" | "listening" | "speaking" | "working" | "waiting";
type FromApp = { c: string; [k: string]: unknown };

const send = (m: Record<string, unknown>) => process.stdout.write(JSON.stringify(m) + "\n");

export async function runAgentMode(): Promise<number> {
  let ctx: Ctx = await context();
  let mode: Mode = ctx.config.trayMode ?? "dry";
  const watcher = new ActivityWatcher(ctx.platform, ctx.store, ctx.policy);
  let working: Working | null = null;
  let listening = false;
  let lastLine = "";
  let iconVisible = true;
  let session = { on: false, speaking: false };
  let seq = 0;
  const trayReplies = new Map<string, (v: unknown) => void>();

  // Voice needs no key on a Mac: an API voice with no key set falls back to this Mac's own speech recognition.
  const hasKey = async (p: string) => !!(await ctx.secrets.get(p).catch(() => null));
  if (process.platform === "darwin" && (ctx.config.speech.provider === "openai" || ctx.config.speech.provider === "gemini") && !(await hasKey(ctx.config.speech.provider))) {
    ctx.config.speech.provider = "macos";
    saveConfig(ctx.config);
  }
  let keys = { openai: await hasKey("openai"), gemini: await hasKey("gemini") };
  const voice = () => voiceLabel({ provider: ctx.config.provider, hasOpenAIKey: keys.openai, hasGeminiKey: keys.gemini, choice: ctx.config.setupChoice, speech: ctx.config.speech.provider });

  const panel: PanelState = emptyPanel(mode, ctx.config.speech.provider);
  let perms = { screen: false, accessibility: false };
  const refreshPerms = async () => {
    const p = await ctx.platform.permissions().catch(() => null);
    const next = { screen: p?.screen === true, accessibility: p?.accessibility === true };
    const changed = next.screen !== perms.screen || next.accessibility !== perms.accessibility;
    perms = next;
    if (changed) status();
  };

  /** Ask the app something and wait for its answer (checks: evaluate a page, read the window state). */
  const askTray = <T>(msg: Record<string, unknown>, timeoutMs = 10_000): Promise<T | null> => {
    const id = String(++seq);
    return new Promise((resolve) => {
      const timer = setTimeout(() => { trayReplies.delete(id); resolve(null); }, timeoutMs);
      trayReplies.set(id, (v) => { clearTimeout(timer); trayReplies.delete(id); resolve(v as T); });
      send({ ...msg, id });
    });
  };

  const evidenceDir = process.env.JARVIS_EVIDENCE_DIR ?? join(dataDir(), "evidence");
  const run = (cmd: string, args: string[]) => new Promise<{ ok: boolean; out: string }>((resolve) => execFile(cmd, args, { timeout: 60_000 }, (e, out, err) => resolve({ ok: !e, out: `${out}${err}`.trim() })));
  // Checks only: these exist when the app was started with JARVIS_EVIDENCE=1, never otherwise.
  const evidence = process.env.JARVIS_EVIDENCE === "1" ? {
    capture: async (name: string) => {
      mkdirSync(evidenceDir, { recursive: true });
      const file = join(evidenceDir, `${name.replace(/[^a-z0-9-]/gi, "_")}.png`);
      const r = await run("/usr/sbin/screencapture", ["-x", "-t", "png", file]);
      return { ok: r.ok, file, out: r.out };
    },
    evaluate: async (target: string, js: string) => askTray<{ result: unknown }>({ t: "eval", target, js }),
    trayState: async () => askTray<Record<string, unknown>>({ t: "state" }),
    feedVoice: async (path: string) => { send({ t: "voice-file", path }); return { ok: true }; },
    injectVoice: async (path: string) => { send({ t: "voice-inject", path }); return { ok: true }; },
    setSession: async (on: boolean, mic: boolean) => { send({ t: "session-set", on, mic }); return { ok: true }; },
    transcribe: async (path: string) => {
      const h = helperPath();
      if (!h) return { ok: false, out: "no helper" };
      return run(h, ["transcribe", path]);
    },
    open: async (what: string, step?: number) => {
      if (what === "panel") showPanel({}, true);
      else send({ t: "open", url: flowUrl(step ?? 1), window: true, step: step ?? 1 });
      return { ok: true };
    },
  } : undefined;

  const opts = {
    store: ctx.store, platform: ctx.platform, secrets: ctx.secrets, isWatching: () => watcher.running,
    iconVisible: () => iconVisible,
    onSetup: async (c: typeof ctx.config) => {
      ctx = { ...ctx, config: c }; keys = { openai: await hasKey("openai"), gemini: await hasKey("gemini") };
      bump(panel, { voice: voice().label });
      applyWatch(); status();
    },
    onAsk: async (text: string, launch?: { talk: boolean }) => {
      if (!launch) return askFromSetup(text);
      if (working || panel.confirm) return { ok: false, error: "Finish the current request first." };
      if (needsSetup()) return { ok: false, error: "Choose a model and finish setup first." };
      showPanel({ status: "idle", error: null, partial: null }, !text);
      if (launch.talk && !session.on) send({ t: "session-set", on: true, mic: true, source: "setup" });
      if (text) void runText(text);
      return { ok: true };
    },
    onMode: (m: Mode) => { mode = m; ctx.config.trayMode = m; status(); bump(panel, { mode: m }); },
    onOpen: (what: "setup" | "ready") => openWindow(what === "setup" ? "setup" : "auto"),
    panel: {
      get: () => ({ ...panel, mode, session: session.on, speaking: session.speaking }),
      answer: (text: string) => { if (!answerWaiter) return false; answerWaiter(text); return true; },
      confirm: (id: string, ok: boolean) => { const w = confirmWaiters.get(id); if (!w) return false; w(ok); return true; },
      driveAndRedo: async () => {
        mode = "drive"; ctx.config.trayMode = "drive"; saveConfig(ctx.config); status();
        if (!lastTask) return { ok: false, error: "There is nothing to do again." };
        void runText(lastTask);
        return { ok: true };
      },
      dashboard: () => send({ t: "open", url: dash.url, window: false }),
      close: () => send({ t: "panel-close" }),
    },
    onRestart: () => {
      const c = loadConfig(); c.permRestarts = (c.permRestarts ?? 0) + 1; c.setupStep = 3; saveConfig(c);
      send({ t: "restart" });
    },
    evidence,
  };
  const dash = await startDashboard({ ...opts, port: ctx.config.dashboardPort }).catch(() => startDashboard({ ...opts, port: 0 }));
  const flowUrl = (step?: number) => `${dash.url}onboarding?t=${dash.token}${step ? `&step=${step}` : ""}&icon=${iconVisible ? 1 : 0}`;
  const setupUrl = flowUrl();
  const panelUrl = `${dash.url}panel?t=${dash.token}`;
  // So `jarvis setup` and `jarvis dashboard` in a terminal can ask this app instead of starting a second server.
  const agentFile = join(dataDir(), "agent.json");
  writeFileSync(agentFile, JSON.stringify({ pid: process.pid, url: dash.url, token: dash.token }) + "\n", { mode: 0o600 });
  const removeAgentFile = () => { try { const j = JSON.parse(readFileSync(agentFile, "utf8")); if (j.pid === process.pid) rmSync(agentFile, { force: true }); } catch { /* gone */ } };
  process.on("exit", removeAgentFile);
  // A quit, a signal, a crash: nothing Jarvis pressed stays pressed.
  installReleaseOnExit(ctx.platform, { log: (l) => ctx.store.turn("safety", l, {}, "agent") });

  /** Not finished: the flow was never completed, or the chosen AI's disclosure is not accepted. */
  const needsSetup = () => !ctx.config.onboarded || !hasAccepted(ctx.config.provider, ctx.config);
  const permsMissing = () => ctx.platform.name === "macos" && !(perms.screen && perms.accessibility);
  /** One window: setup when something is missing, otherwise the Jarvis panel. */
  const openWindow = async (what: "setup" | "auto") => {
    ctx = { ...ctx, config: loadConfig() };
    await refreshPerms();
    if (what === "setup") send({ t: "open", url: flowUrl(1), window: true, step: 1 });
    else if (ctx.config.onboarded && !ctx.config.providerReviewed && ctx.platform.name === "macos") {
      send({ t: "open", url: flowUrl(1), window: true, step: 1 });
    } else if (needsSetup()) { const step = ctx.config.onboarded ? 2 : Math.min(ctx.config.setupStep ?? 1, 2); send({ t: "open", url: flowUrl(step), window: true, step }); }
    else if (permsMissing()) send({ t: "open", url: flowUrl(3), window: true, step: 3 });
    else showPanel({}, true);
    status();
  };

  const state = (): State => (panel.confirm || panel.question ? "waiting" : session.speaking ? "speaking" : listening ? "listening" : working ? "working" : session.on ? "listening" : watcher.running ? "watching" : "idle");
  const status = () => {
    const s = state();
    const lines = [
      s === "working" ? `Working: ${working!.task.slice(0, 60)}` : s === "waiting" ? "Waiting for you" : s === "listening" ? "Listening" : s === "speaking" ? "Speaking" : s === "watching" ? "Watching your activity" : "Idle",
      `Mode: ${mode === "dry" ? "Dry run" : mode === "drive" ? "Drive" : "Guide"}`,
      voice().label,
      ...(lastLine ? [lastLine.slice(0, 80)] : []),
    ];
    // A Dock icon while setup is not finished or a permission is missing, or when the person asked for one.
    const dock = needsSetup() || permsMissing() || ctx.config.showInDock === true;
    send({
      t: "status", state: s, lines, mode, watching: watcher.running, working: !!working, dashboardUrl: dash.url, setupUrl, panelUrl,
      businessUrl: BUSINESS_URL, onboarded: ctx.config.onboarded, voice: ctx.config.speech.provider !== "none", speech: ctx.config.speech.provider,
      voiceEngine: voice().engine, session: session.on, dock, showInDock: ctx.config.showInDock === true, indicator: ctx.config.indicator ?? "auto",
    });
  };
  const applyWatch = () => {
    if (ctx.config.watchActivity && ctx.policy.activity.enabled) watcher.start(); else watcher.stop();
  };

  /** Show the panel and tell its page something changed. The page updates from data; it is never reloaded. */
  // `focus` only when the person opened the panel (menu, indicator, hotkey window, reopen): updates never take the keyboard
  // from the app the person is using, or Jarvis would end up acting on its own window.
  const showPanel = (change: Partial<PanelState> = {}, focus = false) => { bump(panel, { mode, voice: voice().label, ...change }); send({ t: "panel", url: panelUrl, focus }); status(); };
  const speak = (text: string) => { if (session.on && text) send({ t: "speak", text }); };

  // ---- questions and yeses, both in the panel
  let answerWaiter: ((text: string | null) => void) | null = null;
  const askInPanel = (q: string): Promise<string | null> => new Promise((resolve) => {
    showPanel({ status: "question", question: q });
    speak(q);
    const timer = setTimeout(() => { answerWaiter = null; resolve(null); }, 600_000);
    answerWaiter = (t) => { clearTimeout(timer); answerWaiter = null; showPanel({ question: null, status: "working" }); resolve(t); };
  });
  const confirmWaiters = new Map<string, (ok: boolean) => void>();
  /** The person's yes, in the panel. Unanswered in two minutes means no. */
  const ask: Asker = (req: ConfirmRequest) => new Promise((resolve) => {
    const id = String(++seq);
    const pause = req.kind === "pause";
    if (!pause) panel.steps.push({ text: req.action, state: "waiting" });
    const voiceEligible = confirmWaiters.size === 0 && (pause || req.voiceEligible === true) && voice().engine === "mac";
    showPanel({ status: "waiting", confirm: { id, voiceEligible, kind: pause ? "pause" : "confirm", title: req.title, action: req.action, reason: req.reason, allow: req.allowLabel ?? "Allow once", deny: req.denyLabel ?? "Not now" } });
    speak(voiceEligible ? (pause ? req.title : `${req.action}?`) : `${req.action}. Please review this in the panel.`);
    const timer = setTimeout(() => done(false), 120_000);
    const done = (ok: boolean) => {
      clearTimeout(timer); confirmWaiters.delete(id);
      if (!pause) {
        const last = panel.steps[panel.steps.length - 1];
        if (last?.state === "waiting") panel.steps.pop();
      }
      showPanel({ status: "working", confirm: null });
      resolve(ok);
    };
    confirmWaiters.set(id, done);
  });

  /** A request from setup's last step or the panel box. */
  const askFromSetup = async (text: string): Promise<{ ok: boolean; error?: string }> => {
    if (working) return { ok: false, error: "Jarvis is already working on a task. Stop it first." };
    void runText(text);
    return { ok: true };
  };

  let lastTask: string | null = null;
  /** The last few requests and results, so "now open the other one" can be understood. */
  const conversation = new Conversation();
  /** Jarvis's own commands, when the model chooses them. */
  const jarvisCommand = async (what: "activity" | "settings" | "mode", m?: "drive" | "dry" | "guide"): Promise<string> => {
    if (what === "activity") { send({ t: "open", url: dash.url, window: false }); return "Opened your Jarvis activity dashboard."; }
    if (what === "settings") { void openWindow("setup"); return "Opened Jarvis's settings."; }
    if (m) { mode = m; ctx.config.trayMode = m; saveConfig(ctx.config); status(); return `Switched to ${m === "dry" ? "Dry run" : m === "drive" ? "Drive" : "Guide"} for the next requests.`; }
    return "Nothing to do.";
  };
  const runText = async (input: string, o: { heard?: boolean } = {}) => {
    if (working) { showPanel({ error: "Jarvis is already working on a task. Say stop, or press Esc twice, first." }); return; }
    const current: Working = { task: input, guidance: [], stop: { stopped: false } };
    working = current;
    try {
      const text = input;
      showPanel({ status: "working", heard: o.heard ? text : null, partial: null, task: text, steps: [], question: null, result: null, plannedOnly: false, error: null, confirm: null, suggestion: null });
      // Every request goes to the model, with the moment's context; only the model's steps act on the screen.
      let model;
      try { model = await modelFor(ctx); } catch (e) {
        if (e instanceof NeedsDisclosure) { send({ t: "open", url: flowUrl(2), window: true, step: 2 }); showPanel({ status: "error", error: "Read what Jarvis sends first: setup is open at that step." }); }
        else showPanel({ status: "error", error: (e as Error).message });
        return;
      }
      lastTask = text;
      // The person's app goes back in front before anything is looked at or done; the panel stays visible on top.
      send({ t: "yield" });
      await new Promise((r) => setTimeout(r, 400));
      const taskMode = mode;
      if (current.stop.stopped) { showPanel({status: "finished", result: "Stopped."}); return; }
      bump(panel, { taskMode });
      status();
      const opened: string[] = [];
      const refinements: string[] = [];
      const r = await runTask({
        takeGuidance: () => {
          const updates = current.guidance.splice(0);
          refinements.push(...updates);
          return updates;
        },
        task: text, mode: taskMode, model, platform: ctx.platform, policy: ctx.policy, store: ctx.store, ask, stopSignal: working.stop, maxSteps: ctx.config.maxSteps,
        jarvis: jarvisCommand,
        context: conversation.begin(model),
        answer: async (q) => {
          const reply = await askInPanel(q);
          if (reply) refinements.push(reply);
          return reply;
        },
        report: (e) => {
          if (e.t === "say") { panel.steps.push({ text: e.text, state: "said" }); showPanel(); speak(e.text); }
          if (e.t === "command") {
            const st = stepState(taskMode, e.decision, e.outcome);
            const last = panel.steps[panel.steps.length - 1];
            // A step that waited for a yes is already listed: update it rather than list it twice.
            if (last?.state === "waiting" && e.decision === "ask" && taskMode !== "dry") { last.state = st; if (e.outcome === "failed") last.detail = e.text; }
            // Jarvis's own commands read as what they did ("Opened your Jarvis activity dashboard.").
            else panel.steps.push({ text: e.command.startsWith("jarvis ") && st === "done" ? e.text : e.command, state: st, ...(st === "failed" || st === "refused" || st === "would-ask" ? { detail: e.text } : {}) });
            if (e.command.startsWith("open ") && e.outcome === "done") opened.push(e.command.slice(5));
            lastLine = `${e.command}: ${taskMode === "dry" ? (e.decision === "ask" ? "would ask" : e.decision === "deny" ? "refused" : "would run") : e.outcome}`;
            showPanel();
          }
          if (e.t === "end") lastLine = e.summary;
        },
      });
      const acting = panel.steps.filter((s) => s.state !== "said");
      const doneSteps = acting.filter((s) => s.state === "done").map((s) => s.text);
      const failed = acting.find((s) => s.state === "failed" || s.state === "refused");
      let result: string | null = null, error: string | null = null, plannedOnly = false;
      if (current.stop.stopped) result = "Stopped.";
      else if (r.status === "steps" || r.status === "refused" || r.status === "failed") error = r.summary;
      else if (r.status === "stopped") result = "Stopped.";
      else if (r.status === "declined") result = "Approval was not received. I stopped there.";
      else if (r.status === "asked") result = "Waiting for your answer.";
      else if (taskMode === "dry") { plannedOnly = acting.length > 0; result = acting.length ? `Planned only, nothing was done: ${acting.map((s) => s.text).join(", then ")}.` : r.summary; }
      else if (failed) error = `${failed.text}: ${failed.detail ?? "it did not work"}`;
      else if (taskMode === "guide") result = r.summary || "Shown on your screen.";
      else if (model.provider !== "demo" && r.status === "finished") {
        const record = doneSteps.length ? "Actions taken: " + doneSteps.join(", ") : "No desktop action was recorded.";
        result = record + "\nModel response: " + r.summary;
      }
      // Scripted demo summaries describe the commands that ran.
      else result = doneSteps.length ? `Done: ${doneSteps.map((t) => t.replace(/\.$/, "")).join(", then ")}.` : r.summary;
      let suggestion: PanelState["suggestion"] = null;
      for (const app of opened) {
        const loose = looseOpen(text, app);
        if (loose) { result = `${loose.note} ${result ?? ""}`.trim(); if (loose.offerActivity) suggestion = { text: "Did you mean your Jarvis activity?", action: "dashboard" }; }
      }
      showPanel({ status: error ? "error" : "finished", question: null, confirm: null, result, error, plannedOnly, suggestion });
      conversation.remember(text, error ?? result ?? "", Date.now(), refinements);
      const modelReply = !error && !current.stop.stopped && r.status === "finished" && model.provider !== "demo" && taskMode === "drive";
      speak(modelReply ? r.summary : error ?? result ?? "");
    } finally {
      working = null;
      status();
    }
  };

  // ---- realtime voice (OpenAI Realtime, Gemini Live), when the person has that provider's key
  let rt: RealtimeVoice | null = null;
  const startRealtime = async () => {
    const engine = voice().engine;
    if (engine !== "openai" && engine !== "gemini") return;
    const activeSession = session;
    const key = await ctx.secrets.get(engine).catch(() => null);
    if (!session.on || session !== activeSession) return;
    if (!key) { showPanel({ status: "error", error: `No ${engine === "openai" ? "OpenAI" : "Gemini"} key is saved.` }); return; }
    const task = `voice-${Date.now()}`;
    let step = 0;
    let halted = false;
    const events = {
      audio: (pcm: Buffer) => send({ t: "rt-play", data: pcm.toString("base64") }),
      speechStarted: () => { send({ t: "rt-flush" }); rt?.cancel(); },
      transcript: (_role: string, t: string) => showPanel({ result: t }),
      error: (m: string) => showPanel({ status: "error", error: m }),
      toolCall: async (call: ToolCall) => {
        const connection = rt;
        if (!connection || connection !== client) return;
        if (call.name === "stop") { halted = true; stopTask(); connection.sendToolResult(call, "Stopped."); return; }
        if (halted) { connection.sendToolResult(call, "Stopped. Start a new voice session to continue."); return; }
        if (call.name === "look") {
          const obs = await observe(ctx.platform, ctx.policy, { picture: false });
          if (rt === connection) connection.sendToolResult(call, observationText("(voice)", mode, obs));
          return;
        }
        const line = String(call.args.command ?? "");
        const c = parseLine(line);
        if ("why" in c) { connection.sendToolResult(call, `Not a command: ${c.why}.`); return; }
        const before = await observe(ctx.platform, ctx.policy, { picture: false });
        if (rt !== connection || halted) return;
        const res = await act(c, { platform: ctx.platform, policy: ctx.policy, store: ctx.store, mode,
          ask: async q => (await ask(q)) && rt === connection && !halted, obs: before, task, step: ++step, index: 0, executed: new Set() });
        panel.steps.push({ text: describe(c), state: stepState(mode, res.verdict.decision, res.outcome) });
        showPanel();
        if (rt !== connection) return;
        let feedback = ACTING.has(c.op) ? `${res.outcome}: ${res.text}` : res.text;
        if (ACTING.has(c.op) && res.outcome === "done") {
          const after = await observe(ctx.platform, ctx.policy, { picture: false });
          feedback += "\n" + observationText("(after voice action)", mode, after);
        }
        if (rt === connection) connection.sendToolResult(call, feedback);
      },
    };
    const client: RealtimeVoice = engine === "openai" ? new OpenAIRealtime({ key, events }) : new GeminiLive({ key, events });
    rt?.close();
    rt = client;
    try { await client.connect(); if (rt !== client) return; send({ t: "rt-ready", rate: rt.inputRate }); showPanel({ status: "listening", voice: voice().label }); }
    catch (e) { if (rt !== client) return; rt = null; showPanel({ status: "error", error: (e as Error).message }); }
  };

  applyWatch();
  await refreshPerms();
  bump(panel, { voice: voice().label });
  status();
  const permTimer = setInterval(() => void refreshPerms(), 5000);
  permTimer.unref();

  const stopTask = () => {
    if (working) working.stop.stopped = true;
    answerWaiter?.(null);
    for (const decline of confirmWaiters.values()) decline(false);
    send({ t: "stop-speaking" });
    void releaseQuietly(ctx.platform, "stop");
  };
  let utterancePrompt: string | null | undefined;
  const receiveRequest = (text: string, heard: boolean) => {
    const beganWith = utterancePrompt;
    utterancePrompt = undefined;
    const t = text.trim();
    if (!t) return;
    const control = voiceControl(t);
    if (heard && session.on && ["stop listening", "turn off talk", "end voice session"].includes(t.toLowerCase().replace(/[.!?]+$/, ""))) {
      send({ t: "session-set", on: false, mic: false });
      return;
    }
    if (control === "stop") {
      ctx.store.turn("stop", "The person said stop", {}, "person");
      stopTask();
      showPanel({ result: working ? "Stopping." : "Stopped." });
      return;
    }
    if (heard && control === "repeat") {
      speak(panel.question ?? panel.confirm?.action ?? panel.result ?? "What would you like me to repeat?");
      return;
    }
    // A model clarification is different from permission to perform a gated action.
    if (answerWaiter && !panel.confirm) { answerWaiter(t); return; }
    if (heard && control === "confirm") {
      const pending = panel.confirm;
      if (pending?.voiceEligible && pending.id === beganWith && confirmWaiters.size === 1 && !session.speaking) {
        confirmWaiters.get(pending.id)?.(true);
      } else speak(pending?.voiceEligible ? "Please answer again now." : pending ? "Please review this action in the panel." : "There is nothing waiting for approval.");
      return;
    }
    if (panel.confirm) {
      if (control === "deny") confirmWaiters.get(panel.confirm.id)?.(false);
      else speak("Use the panel to approve this action or say cancel.");
      return;
    }
    if (heard && working && !working.stop.stopped) {
      working.guidance.push(t.slice(0, 1500));
      if (working.guidance.length > 6) working.guidance.shift();
      showPanel({ heard: t, status: "working", result: "Updating the plan…" });
      return;
    }
    void runText(t, { heard });
  };
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of rl) {
    let m: FromApp;
    try { m = JSON.parse(line); } catch { continue; }
    switch (m.c) {
      case "hello": status(); break;
      case "open":
        iconVisible = m.iconVisible !== false;
        void openWindow("auto");
        break;
      case "dock":
        ctx.config.showInDock = m.on === true;
        saveConfig(ctx.config);
        status();
        break;
      case "indicator":
        if (m.value === "on" || m.value === "off" || m.value === "auto") { ctx.config.indicator = m.value; saveConfig(ctx.config); status(); }
        break;
      case "ask":
        if (typeof m.text === "string") receiveRequest(m.text, m.heard === true);
        break;
      case "listening":
        listening = m.on === true; status();
        if (listening) showPanel({ status: "listening", partial: "", heard: null, error: null, result: null, plannedOnly: false, steps: working ? panel.steps : [], question: panel.question });
        else if (!session.on && panel.status === "listening") bump(panel, { status: "idle", partial: null });
        break;
      case "partial":
        if (typeof m.text === "string" && m.text.trim()) {
          if (utterancePrompt === undefined) utterancePrompt = panel.confirm?.id ?? null;
          showPanel({ partial: m.text });
        }
        break;
      // Voice could not run: say so at once, on screen.
      // The microphone gives no sound, or sound but no words: said in the panel while it keeps listening.
      case "voice-hint": if (typeof m.text === "string") showPanel({ error: m.text }); break;
      case "voice-error": listening = false; status(); showPanel({ status: "error", partial: null, error: typeof m.message === "string" ? m.message : "Voice did not work." }); break;
      case "panel": showPanel({}, true); break;
      // Said once, in the panel (for example: another copy of Jarvis was closed so only one runs).
      case "notice": if (typeof m.text === "string") bump(panel, { result: m.text }); break;
      case "heard-nothing": listening = false; status(); showPanel({ status: "idle", partial: null, error: "Jarvis heard nothing. Hold Control-Option-Space while you talk, or type below." }); break;
      case "session":
        utterancePrompt = undefined;
        session = { on: m.on === true, speaking: false };
        bump(panel, { status: working || panel.confirm ? panel.status : session.on ? "listening" : "idle", partial: null });
        status();
        if (session.on && (voice().engine === "openai" || voice().engine === "gemini")) void startRealtime();
        if (!session.on && rt) { (rt as RealtimeVoice).close(); rt = null; }
        break;
      case "speaking": session.speaking = m.on === true; bump(panel, {}); status(); break;
      case "barge-in": ctx.store.turn("barge-in", "The person talked over Jarvis", {}, "person"); bump(panel, {}); break;
      case "rt-audio": if (rt && typeof m.data === "string") (rt as RealtimeVoice).sendAudio(Buffer.from(m.data, "base64")); break;
      case "rt-stop": (rt as RealtimeVoice | null)?.close(); rt = null; break;
      case "voice": {
        listening = false; status();
        const path = typeof m.path === "string" ? m.path : "";
        let audio: Buffer | null = null;
        try { if (statSync(path).size < 25 * 1024 * 1024) audio = readFileSync(path); } catch { audio = null; }
        try { rmSync(dirname(path).includes("jarvis-voice-") ? dirname(path) : path, { recursive: true, force: true }); } catch { /* already gone */ }
        if (!audio) { showPanel({ status: "error", error: "Nothing was recorded. Is the microphone allowed for Jarvis?" }); break; }
        try {
          const text = await transcribe(audio, "audio/wav", ctx.config, ctx.secrets);
          if (!text) { showPanel({ status: "error", error: "Jarvis did not catch that. Try again, or type below." }); break; }
          receiveRequest(text, true);
        } catch (e) { showPanel({ status: "error", error: (e as Error).message }); }
        break;
      }
      case "mode":
        if (m.mode === "dry" || m.mode === "drive" || m.mode === "guide") {
          mode = m.mode;
          ctx.config.trayMode = mode;
          saveConfig(ctx.config);
          showPanel();
        }
        break;
      case "watch":
        ctx.config.watchActivity = m.on === true;
        saveConfig(ctx.config);
        applyWatch(); status();
        break;
      case "stop": stopTask(); break;
      case "eval-result":
      case "state-result": { const r = trayReplies.get(String(m.id)); if (r) r(m); break; }
      case "dashboard": send({ t: "open", url: dash.url, window: false }); break;
      case "setup": void openWindow("setup"); break;
      case "quit": ctx.platform.releaseAllSync("quit"); rl.close(); break;
    }
  }
  { const w = working as { stop: { stopped: boolean } } | null; if (w) w.stop.stopped = true; }
  (rt as RealtimeVoice | null)?.close();
  watcher.stop();
  dash.server.close();
  send({ t: "bye" });
  return 0;
}
