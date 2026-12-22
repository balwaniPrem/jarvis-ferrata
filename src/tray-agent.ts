/**
 * `jarvis agent`: the side of Jarvis the menu bar (or tray) app runs, talking one JSON line at a time over standard
 * input and output. Nothing else can reach it, apart from the 127.0.0.1 pages it serves to its own windows.
 *
 * App to agent (c): hello, open {iconVisible}, ask {text, heard}, partial {text}, listening {on}, voice {path},
 *   voice-error {message}, heard-nothing, panel {focus}, called, wake {on}, wake-state {on, problem}, confirm {id, ok},
 *   voice-out {id}, session {on, engine}, speaking {on}, barge-in, stop, mode {mode},
 *   watch {on}, dock {on}, rt-start, rt-audio {data}, rt-stop, eval-result {id, result}, state-result {id, ...},
 *   dashboard, setup, quit.
 * Agent to app (t): status {...}, panel {url}, open {url, window, step}, panel-close, speak {text}, stop-speaking,
 *   speak-audio {text, data, last}, listen {asked}, rt-play {data}, rt-flush, restart, eval {id, target, js}, voice-file {path}, session-set {on, mic}, state {id},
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
import { describe, parseLine, ACTING, type Command } from "./agent/commands.ts";
import type { Mode } from "./agent/gate.ts";
import { inBackground, runTask } from "./agent/loop.ts";
import { observe } from "./agent/observe.ts";
import { looseOpen } from "./agent/own.ts";
import { observationText } from "./agent/prompt.ts";
import { loadConfig, saveConfig } from "./config.ts";
import { context, modelFor, NeedsDisclosure, type Ctx } from "./context.ts";
import { startDashboard } from "./dashboard/server.ts";
import { hasAccepted } from "./disclosure.ts";
import { transcribe } from "./models/speech.ts";
import { bump, emptyPanel, Feed, stepState, type FeedItem, type PanelState } from "./panel.ts";
import { islandFor } from "./island.ts";
import { McpHub, readServers } from "./mcp/client.ts";
import { readable, SpeechReader } from "./agent/reading.ts";
import { chosenVoice, Speaker, VOICE_ID, voiceOptions } from "./voice/speak.ts";
import { dataDir, helperPath } from "./paths.ts";
import type { ConfirmRequest } from "./platform/types.ts";
import { voiceControl } from "./voice/controls.ts";
import { Conversation } from "./agent/conversation.ts";
import { BUSINESS_URL } from "./ui/theme.ts";
import { GeminiLive, OpenAIRealtime, voiceLabel, type RealtimeVoice, type ToolCall } from "./voice/realtime.ts";

type Working = { guidance: string[]; task: string; stop: { stopped: boolean }; pause: { paused: boolean }; line: string; steps: number };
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
  panel.pinned = ctx.config.panelPinned === true;
  const feed = new Feed(panel);
  const mcpFile = readServers();
  const mcp = new McpHub(mcpFile.servers, mcpFile.problem);
  /** Listening for "Jarvis": what the app says it is doing now. */
  let ear = false;
  let called = false;
  let wakeProblem = "";
  /** The request being worked on was spoken, so the answer is too. */
  let spokenTurn = false;
  let doneAt = 0;
  const speaker = new Speaker(send, () => chosenVoice(ctx.config, ctx.policy, ctx.secrets), (m) => bump(panel, { error: m }));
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
      thumb: (id: number) => feed.thumbs.get(id) ?? null,
      stop: () => stopTask(),
      pause: (on: boolean) => pauseTask(on),
      pin: (on: boolean) => { ctx.config.panelPinned = on; saveConfig(ctx.config); bump(panel, { pinned: on }); },
      confirm: (id: string, ok: boolean | "idle") => { const w = confirmWaiters.get(id); if (!w) return false; w(ok); return true; },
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
  let askedSent = false;
  const status = () => {
    const s = state();
    const lines = [
      s === "working" ? `Working: ${working!.task.slice(0, 60)}` : s === "waiting" ? "Waiting for you" : s === "listening" ? "Listening" : s === "speaking" ? "Speaking" : s === "watching" ? "Watching your activity" : "Idle",
      `Mode: ${mode === "dry" ? "Dry run" : mode === "drive" ? "Drive" : "Guide"}`,
      voice().label,
      ...(lastLine ? [lastLine.slice(0, 80)] : []),
    ];
    const asked = !!(panel.confirm || panel.question);
    const wantsEar = ctx.config.wakeWord !== false && ctx.config.speech.provider !== "none" && !needsSetup() && ctx.platform.name === "macos";
    if (asked !== askedSent) { askedSent = asked; send({ t: "listen", asked }); }
    // A Dock icon while setup is not finished or a permission is missing, or when the person asked for one.
    const dock = needsSetup() || permsMissing() || ctx.config.showInDock === true;
    send({
      t: "status", state: s, lines, mode, watching: watcher.running, working: !!working, dashboardUrl: dash.url, setupUrl, panelUrl,
      businessUrl: BUSINESS_URL, onboarded: ctx.config.onboarded, voice: ctx.config.speech.provider !== "none", speech: ctx.config.speech.provider,
      voiceEngine: voice().engine, session: session.on, dock, showInDock: ctx.config.showInDock === true, indicator: ctx.config.indicator ?? "auto",
      wake: wantsEar, wakeSetting: ctx.config.wakeWord !== false, voiceOut: ctx.config.voiceOut ?? "", voiceOptions: voiceOptions(ctx.config, ctx.policy, keys.openai),
      island: islandFor({ panel, working: !!working, paused: working?.pause.paused === true, session: session.on, speaking: session.speaking, ear, called: called || listening, line: working?.line ?? "", steps: working?.steps ?? 0, justDone: Date.now() - doneAt < 2000 }),
    });
  };
  const applyWatch = () => {
    if (ctx.config.watchActivity && ctx.policy.activity.enabled) watcher.start(); else watcher.stop();
  };

  /** Show the panel and tell its page something changed. The page updates from data; it is never reloaded. */
  // `focus` only when the person opened the panel (menu, indicator, hotkey window, reopen): updates never take the keyboard
  // from the app the person is using, or Jarvis would end up acting on its own window.
  const showPanel = (change: Partial<PanelState> = {}, focus = false) => { bump(panel, { mode, voice: voice().label, ...change }); send({ t: "panel", url: panelUrl, focus }); status(); };
  /** Aloud when the person is talking with Jarvis: a talk session, or a request they spoke. */
  const aloud = () => session.on || spokenTurn;
  const speak = (text: string) => { if (aloud() && text) speaker.say(text); };

  // ---- questions and yeses, both in the panel
  let answerWaiter: ((text: string | null) => void) | null = null;
  const askInPanel = (q: string): Promise<string | null> => new Promise((resolve) => {
    showPanel({ status: "question", question: q });
    speak(q);
    const timer = setTimeout(() => { answerWaiter = null; resolve(null); }, 600_000);
    answerWaiter = (t) => { clearTimeout(timer); answerWaiter = null; showPanel({ question: null, status: "working" }); resolve(t); };
  });
  const confirmWaiters = new Map<string, (ok: boolean | "idle") => void>();
  /** The person's yes, in the panel. Unanswered in two minutes means no. */
  const ask: Asker = (req: ConfirmRequest) => new Promise((resolve) => {
    const id = String(++seq);
    const pause = req.kind === "pause";
    let waiting: FeedItem | null = null;
    if (!pause) { panel.steps.push({ text: req.action, state: "waiting" }); waiting = feed.add({ kind: "step", text: req.action, state: "waiting" }); }
    const voiceEligible = confirmWaiters.size === 0 && (pause || req.voiceEligible === true) && voice().engine === "mac";
    showPanel({ status: "waiting", confirm: { id, voiceEligible, kind: pause ? "pause" : "confirm", title: req.title, action: req.action, reason: req.reason, ...(req.details ? { details: req.details } : {}), ...(req.idleOffered ? { idle: true } : {}), allow: req.allowLabel ?? "Allow once", deny: req.denyLabel ?? "Not now" } });
    speak(voiceEligible ? (pause ? req.title : `${req.action}?`) : `${req.action}. Please review this in the panel.`);
    const timer = setTimeout(() => done(false), 120_000);
    const done = (ok: boolean | "idle") => {
      clearTimeout(timer); confirmWaiters.delete(id);
      if (waiting) feed.remove(waiting);
      if (ok === "idle" && working) working.line = "Waiting until you are idle";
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
    const current: Working = { task: input, guidance: [], stop: { stopped: false }, pause: { paused: false }, line: "", steps: 0 };
    working = current;
    spokenTurn = o.heard === true;
    called = false;
    speaker.stop();
    feed.clear();
    try {
      const text = input;
      showPanel({ status: "working", heard: o.heard ? text : null, partial: null, task: text, steps: [], question: null, result: null, plannedOnly: false, error: null, confirm: null, suggestion: null, paused: false });
      // Every request goes to the model, with the moment's context; only the model's steps act on the screen.
      let model;
      try { model = await modelFor(ctx); } catch (e) {
        if (e instanceof NeedsDisclosure) { send({ t: "open", url: flowUrl(2), window: true, step: 2 }); showPanel({ status: "error", error: "Read what Jarvis sends first: setup is open at that step." }); }
        else showPanel({ status: "error", error: (e as Error).message });
        return;
      }
      lastTask = text;
      bump(panel, { model: model.provider === "demo" ? "Demo" : model.model || (model.provider === "codex" ? "ChatGPT" : model.provider) });
      // When the person was typing in Jarvis itself, their app gets the keyboard back before anything is looked at.
      send({ t: "yield" });
      await new Promise((r) => setTimeout(r, 250));
      const taskMode = mode;
      if (current.stop.stopped) { showPanel({status: "finished", result: "Stopped."}); return; }
      bump(panel, { taskMode });
      status();
      const opened: string[] = [];
      const refinements: string[] = [];
      /** The model's answer as it is written: shown as it comes, and spoken sentence by sentence when it is for the ear. */
      let writing: FeedItem | null = null, written = "", reader = new SpeechReader(), spokeResult = false;
      const readsAloud = taskMode === "drive" && model.provider !== "demo";
      const r = await runTask({
        pauseSignal: current.pause, mcp,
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
          if (e.t === "look") {
            const what = e.app ? `Looked at ${e.app}` : "Nothing to look at yet";
            feed.add({ kind: "look", text: what, detail: [e.elements ? `${e.elements} controls` : "", e.picture ? "" : "no picture", ...e.notes].filter(Boolean).join(". ") }, e.thumb);
            showPanel();
          }
          if (e.t === "asking") { writing = feed.add({ kind: "model", text: "", live: true }); written = ""; reader = new SpeechReader(); showPanel(); }
          if (e.t === "text" && writing) {
            written += e.piece;
            writing.text = readable(written);
            if (readsAloud) for (const s of reader.push(e.piece)) speak(s);
            bump(panel, {});
          }
          if (e.t === "answer" && writing) {
            writing.text = readable(e.text); writing.live = false;
            if (!writing.text) feed.remove(writing);
            else current.line = writing.text.split("\n")[0]!;
            writing = null;
            showPanel();
          }
          if (e.t === "say") { panel.steps.push({ text: e.text, state: "said" }); showPanel(); speak(readsAloud ? reader.rest(e.text) : e.text); }
          if (e.t === "command") {
            const st = stepState(taskMode, e.decision, e.outcome);
            const what = e.what ?? e.command;
            if (st === "done") current.steps++;
            current.line = what;
            feed.add({ kind: "step", text: what, state: st, ...(st === "failed" || st === "refused" || st === "would-ask" ? { detail: e.text } : e.output ? { detail: e.output.replace(/\s+/g, " ").slice(0, 240) } : {}) });
            const last = panel.steps[panel.steps.length - 1];
            // A step that waited for a yes is already listed: update it rather than list it twice.
            if (last?.state === "waiting" && e.decision === "ask" && taskMode !== "dry") { last.state = st; if (e.outcome === "failed") last.detail = e.text; }
            // Jarvis's own commands read as what they did ("Opened your Jarvis activity dashboard.").
            else panel.steps.push({ text: e.command.startsWith("jarvis ") && st === "done" ? e.text : what, state: st, ...(st === "failed" || st === "refused" || st === "would-ask" ? { detail: e.text } : {}) });
            if (e.command.startsWith("open ") && e.outcome === "done") opened.push(e.command.slice(5));
            lastLine = `${e.command}: ${taskMode === "dry" ? (e.decision === "ask" ? "would ask" : e.decision === "deny" ? "refused" : "would run") : e.outcome}`;
            showPanel();
          }
          if (e.t === "end") {
            lastLine = e.summary;
            if (writing) { feed.remove(writing); writing = null; }
            if (e.status === "finished" && readsAloud) { const left = reader.rest(e.summary); spokeResult = left !== e.summary; if (spokeResult) speak(left); }
          }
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
      doneAt = error || current.stop.stopped ? 0 : Date.now();
      if (!(modelReply && spokeResult)) speak(modelReply ? r.summary : error ?? result ?? "");
    } finally {
      working = null;
      status();
      // The check on the island goes away by itself.
      setTimeout(status, 2100).unref();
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
    const bg = ctx.platform.background;
    let rtApp: string | null = null;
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
          if (typeof call.args.app === "string" && call.args.app.trim()) rtApp = call.args.app.trim();
          const obs = await observe(ctx.platform, ctx.policy, { picture: false, ...(bg ? { app: rtApp } : {}) });
          if (rt === connection) connection.sendToolResult(call, observationText("(voice)", mode, obs));
          return;
        }
        const line = String(call.args.command ?? "");
        const said = parseLine(line);
        if ("why" in said) { connection.sendToolResult(call, `Not a command: ${said.why}.`); return; }
        if (said.op === "look") { rtApp = said.app; connection.sendToolResult(call, `Now looking at ${said.app}. Call look to see it.`); return; }
        let c: Command = said;
        const before = await observe(ctx.platform, ctx.policy, { picture: false, ...(bg ? { app: rtApp } : {}) });
        if (rt !== connection || halted) return;
        if (bg) c = inBackground(c, before, "");
        if (c.op === "start" || c.op === "open") rtApp = c.app;
        const res = await act(c, { background: bg, mcp, stopped: () => halted, platform: ctx.platform, policy: ctx.policy, store: ctx.store, mode,
          ask: async q => { const a = await ask(q); return rt === connection && !halted ? a : false; }, obs: before, task, step: ++step, index: 0, executed: new Set() });
        const st = stepState(mode, res.verdict.decision, res.outcome);
        panel.steps.push({ text: res.what ?? describe(c), state: st });
        feed.add({ kind: "step", text: res.what ?? describe(c), state: st, ...(st === "done" ? {} : { detail: res.text }) });
        showPanel();
        if (rt !== connection) return;
        let feedback = ACTING.has(c.op) ? `${res.outcome}: ${res.text}${res.output ? `\n${res.output}` : ""}` : res.text;
        if (ACTING.has(c.op) && res.outcome === "done") {
          const after = await observe(ctx.platform, ctx.policy, { picture: false, ...(bg ? { app: rtApp } : {}) });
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
  if (mcp.names.length) void mcp.connect();
  await refreshPerms();
  bump(panel, { voice: voice().label });
  status();
  const permTimer = setInterval(() => void refreshPerms(), 5000);
  permTimer.unref();

  const stopTask = () => {
    if (working) { working.stop.stopped = true; working.pause.paused = false; }
    speaker.stop();
    called = false;
    answerWaiter?.(null);
    for (const decline of confirmWaiters.values()) decline(false);
    send({ t: "stop-speaking" });
    void releaseQuietly(ctx.platform, "stop");
  };
  /** Hold between steps. Nothing new starts until the person says go on; a step already running finishes. */
  const pauseTask = (on: boolean) => {
    if (!working || working.pause.paused === on) return;
    working.pause.paused = on;
    ctx.store.turn("pause", on ? "The person paused the task" : "The person let it go on", {}, "person");
    showPanel({ paused: on });
  };
  let utterancePrompt: string | null | undefined;
  /** `wake`: heard after "Jarvis", or as an answer, rather than in a talk session. */
  const receiveRequest = (text: string, heard: boolean, wake = false) => {
    called = false;
    if (heard) bump(panel, { partial: null });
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
    if (heard) spokenTurn = true;
    if (control === "pause" && heard && working && !panel.confirm) { pauseTask(true); return; }
    if (control === "confirm" && heard && working?.pause.paused && !panel.confirm) { pauseTask(false); return; }
    // People talking near the Mac while a question is up: only an answer to it counts.
    if (wake && panel.confirm && control === "request") { status(); return; }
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
        if (typeof m.text === "string") receiveRequest(m.text, m.heard === true, m.wake === true);
        break;
      case "listening":
        listening = m.on === true; status();
        if (listening) showPanel({ status: "listening", partial: "", heard: null, error: null, result: null, plannedOnly: false, steps: working ? panel.steps : [], question: panel.question });
        else if (!session.on && panel.status === "listening") bump(panel, { status: "idle", partial: null });
        break;
      case "partial":
        if (typeof m.text === "string" && m.text.trim()) {
          if (utterancePrompt === undefined) utterancePrompt = panel.confirm?.id ?? null;
          // Said to the island, not on top of the person's work: the panel comes up when the task starts.
          if (m.wake === true) { bump(panel, { partial: m.text }); called = true; status(); } else showPanel({ partial: m.text });
        }
        break;
      // Voice could not run: say so at once, on screen.
      // The microphone gives no sound, or sound but no words: said in the panel while it keeps listening.
      case "voice-hint": if (typeof m.text === "string") showPanel({ error: m.text }); break;
      case "voice-error": listening = false; status(); showPanel({ status: "error", partial: null, error: typeof m.message === "string" ? m.message : "Voice did not work." }); break;
      case "panel": showPanel({}, m.focus === true); break;
      // "Jarvis", and nothing after it yet: the island listens for the next words.
      case "called":
        called = true; status();
        setTimeout(() => { if (called && !panel.partial) { called = false; status(); } }, 8200).unref();
        break;
      case "wake-state":
        ear = m.on === true;
        bump(panel, { wake: ear });
        if (typeof m.problem === "string" && m.problem && m.problem !== wakeProblem) showPanel({ error: `Jarvis cannot listen for its name. ${m.problem}` });
        wakeProblem = typeof m.problem === "string" ? m.problem : "";
        if (ear && !ctx.config.wakeNoticeShown) {
          ctx.config.wakeNoticeShown = true; saveConfig(ctx.config);
          showPanel({ result: "Jarvis now listens for its name. Say \u201cJarvis\u201d, then what you want. This happens on your Mac only: nothing you say is kept or sent until you say its name. macOS shows its orange microphone dot while it listens. To turn it off, choose Listen for \u201cJarvis\u201d in the menu." });
        }
        status();
        break;
      case "wake":
        ctx.config.wakeWord = m.on === true; ctx.config.wakeNoticeShown = true;
        saveConfig(ctx.config);
        status();
        break;
      // Answered on the island itself. The panel's own buttons come over 127.0.0.1.
      case "confirm": { const w = confirmWaiters.get(String(m.id)); if (w) w(m.ok === true); break; }
      case "voice-out": {
        const id = typeof m.id === "string" ? m.id : "";
        if (id && !VOICE_ID.test(id)) break;
        const before = ctx.config.voiceOut;
        ctx.config.voiceOut = id;
        void chosenVoice(ctx.config, ctx.policy, ctx.secrets).then(() => { saveConfig(ctx.config); status(); if (id) showPanel({ result: id === "custom" ? "Replies are now spoken by your custom voice. Their words go to that server." : "Replies are now spoken by OpenAI. Their words go to OpenAI, with your key." }); }, (e: Error) => { ctx.config.voiceOut = before; showPanel({ error: e.message }); });
        break;
      }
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
      case "barge-in": speaker.stop(); ctx.store.turn("barge-in", "The person talked over Jarvis", {}, "person"); bump(panel, {}); break;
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
  mcp.close();
  dash.server.close();
  send({ t: "bye" });
  return 0;
}
