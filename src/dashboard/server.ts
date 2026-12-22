/**
 * The local dashboard, on 127.0.0.1 only. It serves the day's activity, export, onboarding and a preview of the
 * confirm prompt. It answers only requests addressed to 127.0.0.1 or localhost on its own port (so a web page cannot
 * reach it through a DNS trick), and changing settings needs the session token that only Jarvis's own windows have.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { toCsv, toJson } from "../activity/export.ts";
import { reportFor, weekReport } from "../activity/report.ts";
import { dayOf, type Store } from "../activity/store.ts";
import { loadConfig, saveConfig, type Config } from "../config.ts";
import { disclosureKey } from "../disclosure.ts";
import { PROVIDERS, type ProviderId } from "../models/types.ts";
import type { Platform } from "../platform/types.ts";
import type { Secrets } from "../secrets.ts";
import { resourcesDir } from "../paths.ts";
import { confirmPage } from "../ui/confirm.ts";
import { onboardingPage } from "../ui/onboarding.ts";
import { dashboardPage } from "./page.ts";
import { appIconSvg } from "../ui/theme.ts";
import { spawn } from "node:child_process";
import { realRun } from "../platform/run.ts";
import { panelPage } from "../ui/panel.ts";
import type { PanelState } from "../panel.ts";

export const BUNDLE_ID = "ai.ferratalabs.jarvis";
/** The commands setup shows when a permission is on in System Settings but macOS still says it is off. */
export const TCC_FIX = [`tccutil reset ScreenCapture ${BUNDLE_ID}`, `tccutil reset Accessibility ${BUNDLE_ID}`];
import { childPath, codexStatus, type CodexStatus } from "../models/codex.ts";
import { connect, jarvisCommand, plan, TARGETS, type Plan, type Target } from "../connect.ts";

/** What setup can ask of the outside world. Tests hand in fakes; nothing real runs in them. */
export type SetupTools = {
  codexStatus(): Promise<CodexStatus>;
  /** Start `codex login`, which opens the browser for the person's own ChatGPT sign-in. */
  codexLogin(): Promise<{ ok: boolean; message: string }>;
  plan(live: boolean): Promise<Plan[]>;
  connect(target: Target, live: boolean): Promise<{ ok: boolean; message: string }>;
  /** Forget Jarvis's Screen Recording and Accessibility entries (tccutil), so they can be granted afresh. */
  resetPermissions(): Promise<{ ok: boolean; message: string }>;
};

export function realTools(): SetupTools {
  let login: ReturnType<typeof spawn> | null = null;
  return {
    codexStatus: () => codexStatus(),
    async codexLogin() {
      const st = await codexStatus();
      if (!st.installed || !st.path) return { ok: false, message: st.detail };
      if (st.signedIn) return { ok: true, message: "Codex is already signed in." };
      if (!login || login.exitCode !== null) {
        // Codex runs its own sign-in: it opens the browser and keeps its own credentials. Jarvis never sees them.
        login = spawn(st.path, ["login"], { stdio: "ignore", env: { ...process.env, ...childPath(st.path) } });
        login.on("error", () => { login = null; });
        setTimeout(() => { if (login && login.exitCode === null) login.kill(); }, 10 * 60_000).unref();
      }
      return { ok: true, message: "Your browser is opening for ChatGPT sign-in. Finish there; this page updates when Codex is signed in." };
    },
    plan: (live) => plan({ jarvis: jarvisCommand(), live }),
    connect: (target, live) => connect(target, { jarvis: jarvisCommand(), live }),
    async resetPermissions() {
      if (process.platform !== "darwin") return { ok: false, message: "This is for macOS." };
      const out: string[] = [];
      for (const service of ["ScreenCapture", "Accessibility"]) {
        const r = await realRun("/usr/bin/tccutil", ["reset", service, BUNDLE_ID], { timeoutMs: 10000 });
        out.push(`${service}: ${r.ok ? "reset" : "could not be reset"}`);
      }
      return { ok: true, message: `${out.join(", ")}. Now turn Jarvis on again in System Settings, then restart Jarvis.` };
    },
  };
}

export type DashboardOptions = {
  store: Store;
  platform: Platform;
  secrets: Secrets;
  port: number;
  env?: Record<string, string | undefined>;
  isWatching?: () => boolean;
  onSetup?: (c: Config) => void;
  tools?: SetupTools;
  /** The first request typed in setup's last step, and the mode switch there. */
  onAsk?: (text: string, launch?: { talk: boolean }) => Promise<{ ok: boolean; error?: string }>;
  onMode?: (mode: "dry" | "drive" | "guide") => void;
  /** `jarvis setup` from a terminal, asking the running app to show its window. */
  onOpen?: (what: "setup" | "ready") => void;
  /** Whether the menu bar icon can be seen, for setup's last step. */
  iconVisible?: () => boolean;
  /** The Jarvis panel: what it heard, its plan, a question, the result. */
  panel?: {
    get(): PanelState;
    answer(text: string): boolean;
    driveAndRedo(): Promise<{ ok: boolean; error?: string }>;
    close(): void;
    /** The person's answer to a "yes" or a pause, in the panel. */
    confirm?(id: string, ok: boolean | "idle"): boolean;
    /** A small picture from the activity feed, by its item's id. */
    thumb?(id: number): Buffer | null;
    stop?(): void;
    pause?(on: boolean): void;
    pin?(on: boolean): void;
    dashboard?(): void;
  };
  /** Checks only, present when the app was started with JARVIS_EVIDENCE=1. */
  evidence?: {
    capture(name: string): Promise<unknown>;
    evaluate(target: string, js: string): Promise<unknown>;
    trayState(): Promise<unknown>;
    feedVoice(path: string): Promise<unknown>;
    injectVoice(path: string): Promise<unknown>;
    setSession(on: boolean, mic: boolean): Promise<unknown>;
    transcribe(path: string): Promise<unknown>;
    open(what: string, step?: number): Promise<unknown>;
  };
  /** Setup's "Restart Jarvis": relaunch the app so macOS applies a permission. */
  onRestart?: () => void;
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function allowedHost(host: string | undefined, port: number): boolean {
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
}

function send(res: ServerResponse, status: number, type: string, body: string | Buffer, extra: Record<string, string> = {}) {
  res.writeHead(status, {
    "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
    "x-frame-options": "DENY", "content-security-policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; form-action 'self'", ...extra,
  });
  res.end(body);
}

async function readBody(req: IncomingMessage, limit = 16 * 1024): Promise<string> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) { size += (c as Buffer).length; if (size > limit) throw new Error("too large"); chunks.push(c as Buffer); }
  return Buffer.concat(chunks).toString("utf8");
}

export function startDashboard(o: DashboardOptions): Promise<{ server: Server; port: number; token: string; url: string }> {
  const token = randomBytes(24).toString("base64url");
  const env = o.env ?? process.env;
  let port = o.port;
  const tools = o.tools ?? realTools();
  const tokenOk = (t: string | undefined) => !!t && t.length === token.length && timingSafeEqual(Buffer.from(t), Buffer.from(token));

  const server = createServer(async (req, res) => {
    try {
      if (!allowedHost(req.headers.host, port)) return send(res, 403, "text/plain", "Jarvis answers only on 127.0.0.1.");
      const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
      const today = dayOf(new Date());
      const q = (k: string) => url.searchParams.get(k);

      if (req.method === "GET" && url.pathname === "/") {
        const date = q("date") && DATE.test(q("date")!) ? q("date")! : today;
        const r = reportFor(o.store, date);
        const prev = dayOf(new Date(`${date}T12:00:00`).getTime() - 86_400_000);
        const next = date < today ? dayOf(new Date(`${date}T12:00:00`).getTime() + 86_400_000) : null;
        return send(res, 200, "text/html; charset=utf-8", dashboardPage(r, weekReport(o.store, date), { today, prev, next, live: date === today, watching: o.isWatching?.() ?? false }));
      }
      if (req.method === "GET" && (url.pathname === "/favicon.svg" || url.pathname === "/favicon.ico")) {
        return send(res, 200, "image/svg+xml", appIconSvg(64), { "cache-control": "max-age=86400" });
      }
      if (req.method === "GET" && url.pathname.startsWith("/fonts/")) {
        const name = url.pathname.slice(7);
        const dir = resourcesDir(env);
        if (!/^[A-Za-z0-9-]+\.woff2$/.test(name) || !dir || !existsSync(join(dir, "fonts", name))) return send(res, 404, "text/plain", "Not found.");
        return send(res, 200, "font/woff2", readFileSync(join(dir, "fonts", name)), { "cache-control": "max-age=86400" });
      }
      if (req.method === "GET" && url.pathname === "/api/day") {
        const date = q("date") && DATE.test(q("date")!) ? q("date")! : today;
        return send(res, 200, "application/json", JSON.stringify(reportFor(o.store, date)));
      }
      if (req.method === "GET" && (url.pathname === "/export.csv" || url.pathname === "/export.json")) {
        const from = q("from") && DATE.test(q("from")!) ? q("from")! : today;
        const to = q("to") && DATE.test(q("to")!) ? q("to")! : from;
        if (to < from) return send(res, 400, "text/plain", "The end date is before the start date.");
        const csv = url.pathname.endsWith(".csv");
        return send(res, 200, csv ? "text/csv; charset=utf-8" : "application/json", csv ? toCsv(o.store, from, to) : toJson(o.store, from, to), { "content-disposition": `attachment; filename="jarvis-activity-${from}_${to}.${csv ? "csv" : "json"}"` });
      }
      if (req.method === "GET" && url.pathname === "/onboarding") {
        // The page carries the token only when it was opened with it (from Jarvis's own window or `jarvis setup`).
        if (!tokenOk(q("t") ?? undefined)) return send(res, 403, "text/plain", "Open setup from the Jarvis menu or with: jarvis setup");
        const config = loadConfig(env as NodeJS.ProcessEnv);
        const keysSet: Partial<Record<ProviderId, boolean>> = {};
        for (const p of PROVIDERS) if (p !== "demo" && p !== "codex") keysSet[p] = !!(await o.secrets.get(p).catch(() => null));
        const step = Number(q("step")) || undefined;
        return send(res, 200, "text/html; charset=utf-8", onboardingPage(config, await o.platform.permissions(), token, { keysSet, step, iconVisible: q("icon") === "0" ? false : o.iconVisible?.() }));
      }
      if (req.method === "GET" && url.pathname === "/confirm-preview") {
        return send(res, 200, "text/html; charset=utf-8", confirmPage({ title: "Send this?", action: 'Click "Send" in Mail', body: "Jarvis wants to do this for you.", reason: 'The button says "Send". Jarvis asks before it may send.' }, { inlineFonts: false }));
      }
      const json = (status: number, body: unknown) => send(res, status, "application/json", JSON.stringify(body));
      if (url.pathname.startsWith("/api/codex/") || url.pathname.startsWith("/api/connect") || url.pathname.startsWith("/api/setup") || url.pathname.startsWith("/api/permissions") || ["/api/mode", "/api/dock", "/api/ask", "/api/open", "/api/panel", "/api/answer", "/api/redo-drive", "/api/panel/close", "/api/panel/thumb", "/api/stop", "/api/pause", "/api/pin", "/api/wake", "/api/restart", "/api/confirm", "/api/suggestion"].includes(url.pathname) || url.pathname.startsWith("/api/debug/")) {
        // Setup's own requests: the session token, and no other site's origin.
        if (!tokenOk(req.headers["x-jarvis-token"] as string | undefined)) return json(403, { ok: false, error: "Not allowed." });
        const origin = req.headers.origin;
        if (origin && origin !== "null" && !allowedHost(origin.replace(/^http:\/\//, ""), port)) return json(403, { ok: false, error: "Not allowed." });
      }
      if (req.method === "GET" && url.pathname === "/panel") {
        if (!tokenOk(q("t") ?? undefined)) return send(res, 403, "text/plain", "Open the panel from the Jarvis menu.");
        return send(res, 200, "text/html; charset=utf-8", panelPage(token));
      }
      if (req.method === "GET" && url.pathname === "/api/panel") {
        if (!o.panel) return json(404, { ok: false, error: "No panel here." });
        // Asked several times a second: when nothing changed, only the number comes back.
        const p = o.panel.get();
        return json(200, q("since") === String(p.seq) ? { seq: p.seq } : p);
      }
      if (req.method === "GET" && url.pathname === "/api/panel/thumb") {
        const b = o.panel?.thumb?.(Number(q("id")));
        return b ? json(200, { data: `data:image/jpeg;base64,${b.toString("base64")}` }) : json(404, { ok: false });
      }
      if (req.method === "POST" && url.pathname === "/api/stop") { o.panel?.stop?.(); return json(200, { ok: true }); }
      if (req.method === "POST" && (url.pathname === "/api/pause" || url.pathname === "/api/pin")) {
        const b = JSON.parse(await readBody(req)) as { on?: boolean };
        if (url.pathname === "/api/pause") o.panel?.pause?.(b.on === true); else o.panel?.pin?.(b.on === true);
        return json(200, { ok: true });
      }
      if (req.method === "POST" && url.pathname === "/api/wake") {
        const b = JSON.parse(await readBody(req)) as { on?: boolean };
        const c = loadConfig(env as NodeJS.ProcessEnv);
        c.wakeWord = b.on === true;
        c.wakeNoticeShown = true;
        saveConfig(c, env as NodeJS.ProcessEnv);
        o.onSetup?.(c);
        return json(200, { ok: true });
      }
      if (req.method === "POST" && url.pathname === "/api/answer") {
        const b = JSON.parse(await readBody(req)) as { text?: string };
        const text = String(b.text ?? "").trim().slice(0, 2000);
        if (!text) return json(400, { ok: false, error: "Type an answer first." });
        return json(200, { ok: !!o.panel?.answer(text) });
      }
      if (req.method === "POST" && url.pathname === "/api/redo-drive") {
        if (!o.panel) return json(404, { ok: false, error: "No panel here." });
        return json(200, await o.panel.driveAndRedo());
      }
      if (req.method === "POST" && url.pathname === "/api/panel/close") { o.panel?.close(); return json(200, { ok: true }); }
      if (req.method === "POST" && url.pathname === "/api/confirm") {
        const b = JSON.parse(await readBody(req)) as { id?: string; ok?: boolean; idle?: boolean };
        return json(200, { ok: !!o.panel?.confirm?.(String(b.id ?? ""), b.ok === true && b.idle === true ? "idle" : b.ok === true) });
      }
      if (req.method === "POST" && url.pathname === "/api/suggestion") { o.panel?.dashboard?.(); return json(200, { ok: true }); }
      if (url.pathname.startsWith("/api/debug/")) {
        const ev = o.evidence;
        if (!ev) return json(404, { ok: false, error: "Not found." });
        const b = req.method === "POST" ? JSON.parse((await readBody(req)) || "{}") as Record<string, unknown> : {};
        const what = url.pathname.slice("/api/debug/".length);
        if (what === "capture") return json(200, await ev.capture(String(b.name ?? "capture")));
        if (what === "eval") return json(200, await ev.evaluate(String(b.target ?? "panel"), String(b.js ?? "")));
        if (what === "state") return json(200, await ev.trayState());
        if (what === "voice-file") return json(200, await ev.feedVoice(String(b.path ?? "")));
        if (what === "voice-inject") return json(200, await ev.injectVoice(String(b.path ?? "")));
        if (what === "session") return json(200, await ev.setSession(b.on === true, b.mic === true));
        if (what === "transcribe") return json(200, await ev.transcribe(String(b.path ?? "")));
        if (what === "open") return json(200, await ev.open(String(b.what ?? "panel"), typeof b.step === "number" ? b.step : undefined));
        return json(404, { ok: false, error: "Unknown check." });
      }
      if (req.method === "POST" && url.pathname === "/api/restart") {
        if (!o.onRestart) return json(400, { ok: false, error: "Quit Jarvis from its menu and open it again." });
        o.onRestart();
        return json(200, { ok: true });
      }
      if (req.method === "POST" && url.pathname === "/api/permissions/reset") return json(200, await tools.resetPermissions());
      if (req.method === "GET" && url.pathname === "/api/permissions") {
        const p = await o.platform.permissions();
        const c = loadConfig(env as NodeJS.ProcessEnv);
        const all = p.screen === true && p.accessibility === true;
        if (all && c.permRestarts) { c.permRestarts = 0; saveConfig(c, env as NodeJS.ProcessEnv); }
        // On in Settings but still off after a restart: show the fix.
        return json(200, { screen: p.screen === true, accessibility: p.accessibility === true, restarts: all ? 0 : c.permRestarts ?? 0, fix: TCC_FIX });
      }
      if (req.method === "POST" && url.pathname === "/api/permissions/request") {
        const b = JSON.parse(await readBody(req)) as { what?: string };
        if (b.what !== "screen" && b.what !== "accessibility") return json(400, { ok: false, error: "Unknown permission." });
        await o.platform.requestPermission?.(b.what);
        return json(200, { ok: true });
      }
      if (req.method === "POST" && url.pathname === "/api/setup/step") {
        const b = JSON.parse(await readBody(req)) as { step?: number };
        const c = loadConfig(env as NodeJS.ProcessEnv);
        c.setupStep = Math.min(Math.max(Math.round(Number(b.step) || 1), 1), 4);
        saveConfig(c, env as NodeJS.ProcessEnv);
        return json(200, { ok: true });
      }
      if (req.method === "POST" && url.pathname === "/api/mode") {
        const b = JSON.parse(await readBody(req)) as { mode?: string };
        if (b.mode !== "dry" && b.mode !== "drive" && b.mode !== "guide") return json(400, { ok: false, error: "Unknown mode." });
        const c = loadConfig(env as NodeJS.ProcessEnv);
        c.trayMode = b.mode;
        saveConfig(c, env as NodeJS.ProcessEnv);
        o.onMode?.(b.mode);
        return json(200, { ok: true });
      }
      if (req.method === "POST" && url.pathname === "/api/dock") {
        const b = JSON.parse(await readBody(req)) as { on?: boolean };
        const c = loadConfig(env as NodeJS.ProcessEnv);
        c.showInDock = b.on === true;
        saveConfig(c, env as NodeJS.ProcessEnv);
        o.onSetup?.(c);
        return json(200, { ok: true });
      }
      if (req.method === "POST" && url.pathname === "/api/ask") {
        const b = JSON.parse(await readBody(req)) as { text?: string; launch?: boolean; talk?: boolean };
        const text = String(b.text ?? "").trim().slice(0, 2000);
        if (!text && b.launch !== true) return json(400, { ok: false, error: "Type a request first." });
        if (!o.onAsk) return json(400, { ok: false, error: "Open Jarvis from Applications to give it a task." });
        return json(200, await o.onAsk(text, b.launch === true ? { talk: b.talk === true } : undefined));
      }
      if (req.method === "POST" && url.pathname === "/api/open") {
        const b = JSON.parse(await readBody(req)) as { what?: string };
        if (!o.onOpen) return json(400, { ok: false, error: "This is not the menu bar app." });
        o.onOpen(b.what === "ready" ? "ready" : "setup");
        return json(200, { ok: true });
      }
      if (req.method === "GET" && url.pathname === "/api/codex/status") {
        const st = await tools.codexStatus();
        return json(200, { installed: st.installed, signedIn: st.signedIn, detail: st.detail });
      }
      if (req.method === "POST" && url.pathname === "/api/codex/login") {
        const r = await tools.codexLogin();
        return json(r.ok ? 200 : 400, r.ok ? { ok: true, message: r.message } : { ok: false, error: r.message });
      }
      if (req.method === "GET" && url.pathname === "/api/connect/plan") {
        return json(200, { plans: await tools.plan(q("live") === "1") });
      }
      if (req.method === "POST" && url.pathname === "/api/connect") {
        const b = JSON.parse(await readBody(req)) as { target?: string; live?: boolean };
        if (!TARGETS.includes(b.target as Target)) return json(400, { ok: false, error: "Choose Claude Code, Codex or Claude Desktop." });
        return json(200, await tools.connect(b.target as Target, b.live === true));
      }
      if (req.method === "POST" && url.pathname === "/api/setup") {
        const b = JSON.parse(await readBody(req)) as { choice?: Config["setupChoice"]; provider: ProviderId; model?: string; baseUrl?: string; key?: string; speech?: Config["speech"]["provider"]; watch?: boolean; accept?: boolean };
        if (!PROVIDERS.includes(b.provider)) return send(res, 400, "application/json", JSON.stringify({ ok: false, error: "Choose a provider." }));
        if (!b.accept) return json(400, { ok: false, error: "Read what Jarvis sends to this provider, in step 02, and tick the box first." });
        if (b.provider === "codex" && !(await tools.codexStatus()).signedIn) return json(400, { ok: false, error: "Sign in with ChatGPT first, or choose another way for Jarvis to think." });
        const config = loadConfig(env as NodeJS.ProcessEnv);
        config.provider = b.provider;
        if (b.provider !== "demo") {
          if (b.model?.trim() || b.provider === "codex") config.models[b.provider].model = (b.model ?? "").trim().slice(0, 200);
          if ((b.provider === "compatible" || b.provider === "openrouter") && b.baseUrl?.trim()) {
            try { const u = new URL(b.baseUrl.trim()); if (!/^https?:$/.test(u.protocol)) throw new Error(); config.models[b.provider].baseUrl = u.toString().replace(/\/+$/, ""); }
            catch { return send(res, 400, "application/json", JSON.stringify({ ok: false, error: "The server address is not a web address." })); }
          }
          if (b.key && b.provider !== "codex") await o.secrets.set(b.provider, b.key.trim());
        }
        if (b.speech && ["none", "openai", "gemini", "compatible"].includes(b.speech)) config.speech.provider = b.speech;
        config.watchActivity = b.watch !== false;
        if (b.choice === "chatgpt" || b.choice === "claude" || b.choice === "other") config.setupChoice = b.choice;
        config.setupStep = 3;
        config.disclosures[disclosureKey(b.provider, config)] = new Date().toISOString();
        config.onboarded = true;
        config.providerReviewed = true;
        saveConfig(config, env as NodeJS.ProcessEnv);
        o.onSetup?.(config);
        return send(res, 200, "application/json", JSON.stringify({ ok: true }));
      }
      return send(res, 404, "text/plain", "Not found.");
    } catch (e) {
      // Never echo what was posted: it may hold a key.
      return send(res, 500, "application/json", JSON.stringify({ ok: false, error: e instanceof Error && /API key/.test(e.message) ? e.message : "Something went wrong." }));
    }
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(o.port, "127.0.0.1", () => {
      const a = server.address();
      port = typeof a === "object" && a ? a.port : o.port;
      resolve({ server, port, token, url: `http://127.0.0.1:${port}/` });
    });
  });
}
