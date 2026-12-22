import { browsers, homepage } from "../agent/navigation.ts";
/**
 * macOS. Uses the small Swift helper (native/macos/Helper) for input (CGEvent), accessibility (AXUIElement), the
 * picture of the screen (ScreenCaptureKit, which leaves hidden applications out), the input watcher and Jarvis's own
 * windows; plus what ships with macOS: `ioreg` (idle time), `osascript` (a browser's site and private mode), `open`.
 *
 * Needs, each granted by the person in System Settings, Privacy & Security:
 *   Accessibility      to read elements and to act (click, type, keys, scroll) and to watch for Esc twice
 *   Screen Recording   for a picture of the screen
 *   Automation         to work through an app's own scripting (src/apps), to read the site in a supported browser
 *                      (activity) and whether its window is private; macOS asks once per application
 *   Microphone         for the wake word and push to talk (the menu bar app asks)
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { helperPath } from "../paths.ts";
import { confirmPage } from "../ui/confirm.ts";
import { realSys, type Sys } from "./run.ts";
import {
  CaptureUnavailable, InputUnavailable, SUPPORTED_BROWSERS, domainOf, normalizeCombo,
  type Background, type Capability, type ConfirmRequest, type Element, type Focused, type Frame, type Front, type InputEvent, type Permission, type Platform, type Watcher, type WindowTarget,
} from "./types.ts";

const CHROMIUM = ["Google Chrome", "Microsoft Edge", "Brave Browser"];

/* ------------------------------------------------------------------ what programs printed (pure) */

export function parseIdleSeconds(ioreg: string): number {
  const ns = /"HIDIdleTime"\s*=\s*(\d+)/.exec(ioreg)?.[1];
  return ns ? Math.floor(Number(ns) / 1e9) : 0;
}

/** A browser's answer to "{mode, address} of the front window". */
export function parseBrowserFront(app: string, out: string): { domain: string | null; privateWindow: boolean | null } {
  const s = out.trim();
  if (app === "Arc") {
    const m = /^(true|false)\s*,\s*(.*)$/s.exec(s);
    return m ? { domain: domainOf(m[2]), privateWindow: m[1] === "true" } : { domain: domainOf(s), privateWindow: null };
  }
  if (CHROMIUM.includes(app)) {
    const m = /^(normal|incognito)\s*,\s*(.*)$/s.exec(s);
    return m ? { domain: domainOf(m[2]), privateWindow: m[1] === "incognito" } : { domain: domainOf(s), privateWindow: null };
  }
  // Safari does not say whether a window is private.
  return { domain: domainOf(s), privateWindow: null };
}

export function browserScript(app: string): string {
  if (app === "Safari") return `tell application "Safari" to if (count of documents) > 0 then get URL of front document`;
  if (app === "Arc") return `tell application "Arc" to if (count of windows) > 0 then get {incognito of front window, URL of active tab of front window}`;
  return `tell application "${app}" to if (count of windows) > 0 then get {mode of front window, URL of active tab of front window}`;
}

export function parseJson<T>(out: string): T | null {
  const line = out.trim().split(/\r?\n/).filter(Boolean).pop();
  if (!line) return null;
  try { return JSON.parse(line) as T; } catch { return null; }
}

export function toElements(list: unknown): Element[] {
  if (!Array.isArray(list)) return [];
  const els: Element[] = [];
  for (const raw of list) {
    const e = raw as Record<string, unknown>;
    if (typeof e?.role !== "string" || typeof e.x !== "number" || typeof e.y !== "number" || typeof e.w !== "number" || typeof e.h !== "number") continue;
    const secure = e.secure === true || /SecureTextField/.test(e.role);
    els.push({
      id: els.length + 1, role: e.role, label: typeof e.label === "string" ? e.label : "",
      ...(secure ? { secure: true } : typeof e.value === "string" && e.value ? { value: e.value } : {}),
      x: e.x, y: e.y, w: e.w, h: e.h,
      ...(e.enabled === false ? { enabled: false } : {}), ...(e.focused === true ? { focused: true } : {}),
      ...(typeof e.app === "string" ? { app: e.app } : {}), ...(typeof e.path === "string" && e.path ? { path: e.path } : {}),
    });
  }
  return els;
}

const NO_HELPER = "The Jarvis helper for macOS is missing. From the source tree, run: npm run build:helper";
const NO_AX = "macOS has not allowed Jarvis to use accessibility, so it cannot read the screen's elements or act. To allow it: System Settings, Privacy & Security, Accessibility, then turn on the app you run Jarvis from.";
const NO_SCREEN = "macOS has not allowed Jarvis to record the screen, so no picture was taken. To allow it: System Settings, Privacy & Security, Screen Recording, then turn on the app you run Jarvis from.";

/** Why an app's scripting did not answer, in plain words. */
export function scriptProblem(err: string): string {
  if (/-1743|not authori[sz]ed to send/i.test(err)) return "macOS has not allowed Jarvis to control that application. To allow it: System Settings, Privacy & Security, Automation, Jarvis, then turn on the application.";
  if (/-600\b|isn.t running/i.test(err)) return "That application is not running.";
  if (/-1728|Can.t get object/i.test(err)) return "What was asked for is not there.";
  const m = /(?:execution error: )?(?:Error: )*(.+?)(?:\s*\(-?\d+\))?\s*$/s.exec(err.trim());
  return (m?.[1] ?? "The application did not answer.").replace(/^Error: /, "").slice(0, 300);
}

const BROWSER_APPS = [...SUPPORTED_BROWSERS.macos, "Firefox"];

export class MacOS implements Platform {
  readonly name = "macos" as const;
  readonly preview = false;
  private readonly sys: Sys;
  private readonly helper: string | null;
  private automationBlocked = false;

  constructor(sys: Sys = realSys, helper: string | null = helperPath()) {
    this.sys = sys;
    this.helper = helper;
  }

  private async h<T>(args: string[], opts: { input?: string; timeoutMs?: number } = {}): Promise<{ ok: boolean; value: T | null; error: string | null }> {
    if (!this.helper) return { ok: false, value: null, error: NO_HELPER };
    const r = await this.sys.run(this.helper, args, { input: opts.input, timeoutMs: opts.timeoutMs ?? 6000 });
    const value = parseJson<T & { error?: string }>(r.out);
    if (!r.ok || !value || (value as { error?: string }).error) return { ok: false, value: null, error: (value as { error?: string } | null)?.error ?? (r.err.trim() || "The helper did not answer.") };
    return { ok: true, value, error: null };
  }

  /** Working in the background: accessibility and capture through the helper, app scripting through osascript. */
  readonly background: Background = {
    target: async (app) => {
      const r = await this.h<{ app: string | null; pid: number; window: number | null; inFront: boolean; frame?: { x: number; y: number; w: number; h: number } }>(["target", "--app", app]);
      const v = r.value;
      return v?.app ? { app: v.app, pid: v.pid, window: v.window ?? null, inFront: v.inFront === true, frame: v.frame ?? null } : null;
    },
    capture: async (t, opts) => {
      if (!t.window) throw new CaptureUnavailable(`${t.app} has no window that can be pictured now (it may be minimized or on another desktop).`);
      const dir = mkdtempSync(join(tmpdir(), "jarvis-frame-")); // 0700
      const path = join(dir, "frame.jpg"), thumb = join(dir, "thumb.jpg");
      try {
        const r = await this.h<{ width: number; height: number; screen: { w: number; h: number } }>(["window-capture", "--pid", String(t.pid), "--window", String(t.window), "--out", path, "--max-width", String(opts.maxWidth), "--thumb", thumb], { timeoutMs: 12000 });
        if (!r.ok || !r.value) throw new CaptureUnavailable(r.error?.includes("screen recording") ? NO_SCREEN : r.error ?? NO_SCREEN);
        return { bytes: readFileSync(path), mime: "image/jpeg", width: r.value.width, height: r.value.height, screen: r.value.screen, ...(existsSync(thumb) ? { thumb: readFileSync(thumb) } : {}) };
      } finally { rmSync(dir, { recursive: true, force: true }); }
    },
    elements: async (t, opts) => {
      const r = await this.h<{ elements: unknown }>(["window-elements", "--pid", String(t.pid), "--max", String(opts.max)], { timeoutMs: 9000 });
      return r.ok ? toElements(r.value?.elements) : null;
    },
    press: (t, el) => this.quietly("ax-press", { pid: t.pid, path: el.path, role: el.role, label: el.label }),
    setText: (t, el, text, how) => this.quietly("ax-set", { pid: t.pid, path: el.path, role: el.role, label: el.label, text, how, secure: el.secure === true }),
    menu: (t, path) => this.quietly("ax-menu", { pid: t.pid, path }),
    start: async (app) => {
      // -g: it opens behind the person's work.
      const r = await this.sys.run("/usr/bin/open", ["-g", "-a", app], { timeoutMs: 15000 });
      if (!r.ok) throw new InputUnavailable(`macOS could not open "${app}".`);
      for (let i = 0; i < 20; i++) { const t = await this.background.target(app); if (t?.frame) return; await new Promise((x) => setTimeout(x, 250)); }
    },
    raise: async (t) => {
      const pid = t.pid ?? (await this.background.target(t.app))?.pid;
      if (pid) { const r = await this.h(["raise", "--pid", String(pid)]); if (r.ok) return; }
      await this.sys.run("/usr/bin/open", ["-a", t.app], { timeoutMs: 10000 });
    },
    script: async (source, input) => {
      // Long enough for the person to answer macOS's own question the first time. The arguments go over standard input.
      const r = await this.sys.run("/usr/bin/osascript", ["-l", "JavaScript", "-e", source], { input: JSON.stringify(input), timeoutMs: 90_000 });
      if (!r.ok) throw new Error(r.err === "timed out" ? "The application did not answer in time. If macOS is asking whether Jarvis may control it, answer that first." : scriptProblem(r.err));
      return r.out.trim();
    },
    openAddress: async (url, app) => {
      const browser = app ? BROWSER_APPS.find((b) => b.toLowerCase() === app.toLowerCase() || b.toLowerCase().endsWith(` ${app.toLowerCase()}`)) : null;
      if (app && !browser) throw new InputUnavailable(`"${app}" is not a browser Jarvis knows (${BROWSER_APPS.join(", ")}).`);
      const r = await this.sys.run("/usr/bin/open", ["-g", ...(browser ? ["-a", browser] : []), url], { timeoutMs: 15000 });
      if (!r.ok) throw new InputUnavailable("macOS could not open that address.");
    },
    shortcuts: async () => {
      const r = await this.sys.run("/usr/bin/shortcuts", ["list"], { timeoutMs: 5000 });
      return r.ok ? r.out.split("\n").map((l) => l.trim()).filter(Boolean) : [];
    },
    runShortcut: async (name, input) => {
      if (name.startsWith("-")) throw new Error("That is not a Shortcut's name.");
      const r = await this.sys.run("/usr/bin/shortcuts", ["run", name, ...(input === undefined ? [] : ["--input-path", "-"]), "--output-path", "-"], { input: input ?? "", timeoutMs: 120_000 });
      if (!r.ok) throw new Error(r.err.trim().slice(0, 300) || `The Shortcut "${name}" did not finish.`);
      return r.out.trim().slice(0, 4000) || "The Shortcut finished.";
    },
  };

  /** One accessibility step. What to act on goes over standard input, and nothing is pressed on a keyboard. */
  private async quietly(cmd: string, input: Record<string, unknown>) {
    const r = await this.h<{ ok: boolean }>([cmd], { input: JSON.stringify(input), timeoutMs: 12000 });
    if (!r.ok) throw new InputUnavailable(r.error?.includes("Accessibility is not allowed") ? NO_AX : r.error ?? "That could not be done in the background.");
  }

  async foreground(): Promise<Front | null> {
    const r = await this.h<{ app: string | null; bundleId?: string; pid?: number }>(["front"]);
    const app = r.value?.app;
    if (!app) return null;
    const front: Front = { app, bundleId: r.value?.bundleId ?? null, pid: r.value?.pid ?? null, domain: null, privateWindow: null };
    if (!SUPPORTED_BROWSERS.macos.includes(app)) return front;
    const b = await this.sys.run("/usr/bin/osascript", ["-e", browserScript(app)], { timeoutMs: 2500 });
    if (!b.ok) { this.automationBlocked = /-1743|not authori[sz]ed|not allowed/i.test(b.err); return front; }
    this.automationBlocked = false;
    return { ...front, ...parseBrowserFront(app, b.out) };
  }

  async idleSeconds(): Promise<number> {
    return parseIdleSeconds((await this.sys.run("/usr/sbin/ioreg", ["-c", "IOHIDSystem", "-d", "4"])).out);
  }

  async screen() {
    return (await this.h<{ w: number; h: number }>(["screen"])).value;
  }

  async capture(opts: { hiddenApps: readonly string[]; maxWidth: number }): Promise<Frame> {
    const dir = mkdtempSync(join(tmpdir(), "jarvis-frame-")); // 0700
    const path = join(dir, "frame.jpg");
    try {
      const r = await this.h<{ width: number; height: number; screen: { w: number; h: number } }>(
        ["capture", "--out", path, "--max-width", String(opts.maxWidth), "--format", "jpeg", ...opts.hiddenApps.flatMap((a) => ["--hide", a])],
        { timeoutMs: 10000 },
      );
      if (!r.ok || !r.value) throw new CaptureUnavailable(r.error?.includes("screen recording") ? NO_SCREEN : r.error ?? NO_SCREEN);
      const bytes = readFileSync(path);
      return { bytes, mime: "image/jpeg", width: r.value.width, height: r.value.height, screen: r.value.screen };
    } finally {
      // The picture lives in memory only; the file is gone before it is used.
      rmSync(dir, { recursive: true, force: true });
    }
  }

  async privateApps(): Promise<string[]> {
    const running = (await this.h<{ apps: string[] }>(["running"])).value?.apps ?? [];
    const found: string[] = [];
    // Only browsers already running are asked, so asking never starts one.
    for (const app of [...CHROMIUM, "Arc"].filter((a) => running.includes(a))) {
      const script = app === "Arc"
        ? `tell application "Arc" to count (windows whose incognito is true)`
        : `tell application "${app}" to count (windows whose mode is "incognito")`;
      const r = await this.sys.run("/usr/bin/osascript", ["-e", script], { timeoutMs: 2500 });
      // When the browser will not answer, it is treated as showing one: better a missing window than a private one sent.
      if (!r.ok || Number(r.out.trim()) > 0) found.push(app);
    }
    return found;
  }

  async windowsByApp() {
    const r = await this.h<{ windows: { app: string; count: number }[] }>(["windows-by-app"]);
    return r.value?.windows ?? null;
  }

  async elements(opts: { max: number }): Promise<Element[] | null> {
    const r = await this.h<{ elements: unknown }>(["elements", "--max", String(opts.max)], { timeoutMs: 6000 });
    return r.ok ? toElements(r.value?.elements) : null;
  }

  async elementAt(x: number, y: number): Promise<Element | null> {
    const r = await this.h<{ element: unknown }>(["element-at", String(Math.round(x)), String(Math.round(y))]);
    return r.ok && r.value?.element ? toElements([r.value.element])[0] ?? null : null;
  }

  async focused(): Promise<Focused | null> {
    const r = await this.h<Focused>(["focused"]);
    return r.value ? { role: r.value.role ?? "", label: r.value.label ?? "", secure: r.value.secure === true, app: r.value.app ?? null } : null;
  }

  async secureInput(): Promise<boolean> {
    return (await this.h<{ secureInput: boolean }>(["check"])).value?.secureInput === true;
  }

  private async act(args: string[], input?: string) {
    const r = await this.h<{ ok: boolean }>(args, { input, timeoutMs: 15000 });
    if (!r.ok) {
      // The helper failed, timed out or was killed part way: whatever it pressed is let go before anything else.
      await this.releaseAll("an input step failed");
      throw new InputUnavailable(r.error?.includes("Accessibility") ? NO_AX : r.error ?? NO_AX);
    }
  }

  async releaseAll(reason: string) {
    if (!this.helper) return;
    await this.sys.run(this.helper, ["release-all", reason], { timeoutMs: 3000 });
  }

  releaseAllSync(reason: string) {
    if (!this.helper) return;
    try { spawnSync(this.helper, ["release-all", reason], { timeout: 2000, stdio: "ignore" }); } catch { /* nothing more can be done on the way out */ }
  }

  async frontEdited() {
    const r = await this.h<{ edited: boolean | null }>(["front-edited"]);
    return typeof r.value?.edited === "boolean" ? r.value.edited : null;
  }

  async click(x: number, y: number, opts: { button: "left" | "right"; count: number }) {
    await this.act(["click", String(Math.round(x)), String(Math.round(y)), "--button", opts.button, "--count", String(opts.count)]);
  }
  /** The text goes over standard input, never in the arguments, so no other program can read it from the process list. */
  async type(text: string) { await this.act(["type"], text); }
  async key(combo: string) { await this.act(["key", normalizeCombo(combo)]); }
  async scroll(dx: number, dy: number) { await this.act(["scroll", String(Math.round(dx)), String(Math.round(dy))]); }

  async openHomepage(app: string, host: string) {
    const bundle = browsers.get(app);
    if (!bundle || homepage(host) !== host) throw new InputUnavailable("Invalid browser or destination.");
    const r = await this.sys.run("/usr/bin/open", ["-b", bundle, "https://" + host + "/"], { timeoutMs: 10000 });
    if (!r.ok) throw new InputUnavailable("macOS could not open this website.");
  }

  async openApp(name: string) {
    const r = await this.sys.run("/usr/bin/open", ["-a", name], { timeoutMs: 10000 });
    if (!r.ok) throw new InputUnavailable(`macOS could not open "${name}".`);
  }

  async point(x: number, y: number, text: string) {
    if (!this.helper) return;
    // Shown for a few seconds; nothing waits for it.
    const child = spawn(this.helper, ["point", String(Math.round(x)), String(Math.round(y)), text], { stdio: "ignore", detached: true });
    child.unref();
  }

  async watch(onEvent: (e: InputEvent) => void, opts: { record?: boolean; captureText?: boolean } = {}): Promise<Watcher> {
    if (!this.helper) throw new InputUnavailable(NO_HELPER);
    const args = ["watch", ...(opts.record ? ["--record"] : []), ...(opts.captureText ? ["--capture-text"] : [])];
    const child = spawn(this.helper, args, { stdio: ["pipe", "pipe", "ignore"] });
    let buf = "";
    let failed: string | null = null;
    const ready = new Promise<void>((resolve, reject) => {
      child.stdout.on("data", (b: Buffer) => {
        buf += b.toString("utf8");
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
          let e: Record<string, unknown>;
          try { e = JSON.parse(line); } catch { continue; }
          if (e.t === "ready") resolve();
          else if (typeof e.error === "string") { failed = e.error; reject(new InputUnavailable(NO_AX)); }
          else onEvent(e as InputEvent);
        }
      });
      child.on("exit", () => { if (!failed) reject(new InputUnavailable(NO_AX)); });
      child.on("error", () => reject(new InputUnavailable(NO_HELPER)));
    });
    await ready;
    return { stop: () => { child.stdin.end(); child.kill(); } };
  }

  async confirm(req: ConfirmRequest): Promise<boolean | null> {
    if (!this.helper) return null;
    const html = confirmPage(req);
    const r = await this.sys.run(this.helper, ["confirm"], { input: JSON.stringify({ html, width: 480, height: req.details ? 520 : 360, title: "Jarvis", timeoutSeconds: 120 }), timeoutMs: 130000 });
    const v = parseJson<{ ok?: boolean }>(r.out);
    if (!v || typeof v.ok !== "boolean") return null;
    return v.ok;
  }

  async notify(title: string, body: string) {
    await this.sys.run("/usr/bin/osascript", ["-e", "on run argv", "-e", "display notification (item 2 of argv) with title (item 1 of argv)", "-e", "end run", "--", title, body]);
  }

  async permissions(): Promise<Record<Permission, boolean | null>> {
    const c = (await this.h<{ accessibility: boolean; screen: boolean }>(["check"])).value;
    return { accessibility: c?.accessibility ?? null, screen: c?.screen ?? null, automation: this.automationBlocked ? false : null, microphone: null };
  }

  async requestPermission(what: "accessibility" | "screen") {
    await this.h(["request-" + (what === "screen" ? "screen" : "accessibility")], { timeoutMs: 10000 });
  }

  async capabilities(): Promise<Capability[]> {
    if (!this.helper) return [{ what: "helper", available: false, detail: NO_HELPER }];
    const p = await this.permissions();
    return [
      { what: "application", available: true, detail: "The application in front is read." },
      { what: "idle", available: true, detail: "Idle time is read." },
      p.accessibility
        ? { what: "accessibility", available: true, detail: "An application's controls are read and used in the background, and Jarvis can borrow the mouse and keyboard when you say so. Esc twice stops it." }
        : { what: "accessibility", available: false, detail: NO_AX },
      p.screen ? { what: "screen", available: true, detail: "A picture of the screen can be taken, with hidden applications left out." } : { what: "screen", available: false, detail: NO_SCREEN },
      this.automationBlocked
        ? { what: "website", available: false, detail: "Sites are not read: macOS has not allowed Jarvis to ask your browser. To allow it: System Settings, Privacy & Security, Automation." }
        : { what: "website", available: true, detail: `The site (domain only) is read in ${SUPPORTED_BROWSERS.macos.join(", ")}, the first time macOS asks you to allow it.` },
      { what: "apps", available: true, detail: "Mail, Calendar, Reminders, Notes, Messages, Music, Safari and Finder are worked with directly. macOS asks you once for each: System Settings, Privacy & Security, Automation." },
      { what: "private_windows", available: true, detail: "Private and incognito windows are detected in Google Chrome, Microsoft Edge, Brave Browser and Arc. Safari does not say whether a window is private: add Safari to hidden apps if you browse privately in it." },
    ];
  }
}
