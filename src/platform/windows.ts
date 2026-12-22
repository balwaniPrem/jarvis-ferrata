/**
 * Windows (PREVIEW: written against the same interface as macOS, not yet run on a real machine).
 *
 * Uses Windows PowerShell, which every supported Windows has, running native/windows/helper.ps1: SendInput for input
 * (each event marked so the watcher can tell it from the person), UI Automation for elements and password fields,
 * System.Drawing for the picture (hidden applications' windows painted over first), a low-level hook for Esc twice.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { parseJson, toElements } from "./macos.ts";
import { realSys, type Sys } from "./run.ts";
import { resourcesDir } from "../paths.ts";
import { CaptureUnavailable, InputUnavailable, normalizeCombo, type Background, type Capability, type ConfirmRequest, type Element, type Focused, type Frame, type Front, type InputEvent, type Permission, type Platform, type Watcher, type WindowTarget } from "./types.ts";

export function windowsHelper(): string | null {
  const candidates = [process.env.JARVIS_WINDOWS_HELPER, join(dirname(process.execPath), "helper.ps1")];
  const res = resourcesDir();
  if (res) candidates.push(join(res, "..", "native", "windows", "helper.ps1"));
  for (const c of candidates) if (c && existsSync(c)) return c;
  return null;
}

const PS = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"];

export class Windows implements Platform {
  readonly name = "windows" as const;
  readonly preview = true;
  private readonly sys: Sys;
  private readonly helper: string | null;
  constructor(sys: Sys = realSys, helper: string | null = windowsHelper()) { this.sys = sys; this.helper = helper; }

  private async h<T>(args: string[], opts: { input?: string; timeoutMs?: number } = {}): Promise<T | null> {
    if (!this.helper) return null;
    const r = await this.sys.run("powershell.exe", [...PS, this.helper, ...args], { input: opts.input, timeoutMs: opts.timeoutMs ?? 10000 });
    const v = parseJson<T & { error?: string }>(r.out);
    return r.ok && v && !(v as { error?: string }).error ? v : null;
  }

  /** Working in a window that is not in front, through UI Automation's patterns. PREVIEW: not yet run on a real desktop. */
  readonly background: Background = {
    target: async (app) => {
      const v = await this.h<WindowTarget & { app: string | null }>(["target", "-App", app]);
      return v?.app ? { app: v.app, pid: v.pid, window: v.window, frame: v.frame, inFront: v.inFront === true } : null;
    },
    capture: async (t, opts) => {
      const dir = mkdtempSync(join(tmpdir(), "jarvis-frame-"));
      const path = join(dir, "frame.jpg");
      try {
        const v = await this.h<{ width: number; height: number; screen: { w: number; h: number } }>(["window-capture", "-ProcessId", String(t.pid), "-Out", path, "-MaxWidth", String(opts.maxWidth)]);
        if (!v) throw new CaptureUnavailable("That window could not be pictured (it may be minimized).");
        return { bytes: readFileSync(path), mime: "image/jpeg", width: v.width, height: v.height, screen: v.screen };
      } finally { rmSync(dir, { recursive: true, force: true }); }
    },
    elements: async (t, opts) => { const v = await this.h<{ elements: unknown }>(["window-elements", "-ProcessId", String(t.pid), "-Max", String(opts.max)], { timeoutMs: 15000 }); return v ? toElements(v.elements) : null; },
    press: (t, el) => this.quietly("ax-press", { pid: t.pid, path: el.path, role: el.role, label: el.label }),
    setText: (t, el, text, how) => this.quietly("ax-set", { pid: t.pid, path: el.path, role: el.role, label: el.label, text, how, secure: el.secure === true }),
    // Windows lets an application come to the front when it opens; there is no way to ask it not to.
    start: (app) => this.openApp(app),
    raise: async (t) => { const pid = t.pid ?? (await this.background.target(t.app))?.pid; if (pid) await this.h(["raise", "-ProcessId", String(pid)]); },
  };
  private async quietly(cmd: string, input: Record<string, unknown>) {
    if (!this.helper) throw new InputUnavailable("The Windows helper is missing.");
    const r = await this.sys.run("powershell.exe", [...PS, this.helper, cmd], { input: JSON.stringify(input), timeoutMs: 15000 });
    const v = parseJson<{ ok?: boolean; error?: string }>(r.out);
    if (!v?.ok) throw new InputUnavailable(v?.error ?? "That could not be done in the background.");
  }

  async foreground(): Promise<Front | null> {
    const v = await this.h<{ app: string | null; pid: number | null }>(["front"]);
    return v?.app ? { app: v.app, pid: v.pid, privateWindow: null, domain: null } : null;
  }
  async idleSeconds() { return (await this.h<{ seconds: number }>(["idle"]))?.seconds ?? 0; }
  async screen() { return this.h<{ w: number; h: number }>(["screen"]); }
  async privateApps() { return [] as string[]; }
  async capture(opts: { hiddenApps: readonly string[]; maxWidth: number }): Promise<Frame> {
    const dir = mkdtempSync(join(tmpdir(), "jarvis-frame-"));
    const path = join(dir, "frame.jpg");
    try {
      const v = await this.h<{ width: number; height: number; screen: { w: number; h: number } }>(["capture", "-Out", path, "-MaxWidth", String(opts.maxWidth), "-Hide", opts.hiddenApps.join(",") || ","]);
      if (!v) throw new CaptureUnavailable("The screen could not be captured (is the desktop locked?).");
      return { bytes: readFileSync(path), mime: "image/jpeg", width: v.width, height: v.height, screen: v.screen };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  async elements(opts: { max: number }): Promise<Element[] | null> {
    const v = await this.h<{ elements: unknown }>(["elements", "-Max", String(opts.max)]);
    return v ? toElements(v.elements) : null;
  }
  async elementAt(x: number, y: number) {
    const v = await this.h<{ element: unknown }>(["element-at", String(Math.round(x)), String(Math.round(y))]);
    return v?.element ? toElements([v.element])[0] ?? null : null;
  }
  async focused(): Promise<Focused | null> { return this.h<Focused>(["focused"]); }
  async secureInput() { return (await this.focused())?.secure === true; }
  private async act(args: string[], input?: string) {
    const v = await this.h<{ ok: boolean }>(args, { input });
    if (!v) throw new InputUnavailable("Windows did not accept the input.");
  }
  async releaseAll(_reason: string) { await this.h(["release-all"]); }
  releaseAllSync(_reason: string) {
    if (!this.helper) return;
    try { spawnSync("powershell.exe", [...PS, this.helper, "release-all"], { timeout: 4000, stdio: "ignore" }); } catch { /* on the way out */ }
  }
  async click(x: number, y: number, o: { button: "left" | "right"; count: number }) { await this.act(["click", String(Math.round(x)), String(Math.round(y)), ...(o.button === "right" ? ["right"] : []), "-Count", String(o.count)]); }
  async type(text: string) { await this.act(["type"], text); }
  async key(combo: string) { await this.act(["key", normalizeCombo(combo)]); }
  async scroll(dx: number, dy: number) { await this.act(["scroll", String(dx), String(dy)]); }
  async openApp(name: string) {
    const r = await this.sys.run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Start-Process -FilePath $args[0]", name], { timeoutMs: 10000 });
    if (!r.ok) throw new InputUnavailable(`Windows could not open "${name}".`);
  }
  async point(x: number, y: number, text: string) {
    if (!this.helper) return;
    spawn("powershell.exe", [...PS, this.helper, "point", String(Math.round(x)), String(Math.round(y)), text], { stdio: "ignore", detached: true, windowsHide: true }).unref();
  }
  async watch(onEvent: (e: InputEvent) => void): Promise<Watcher> {
    if (!this.helper) throw new InputUnavailable("The Windows helper is missing.");
    const child = spawn("powershell.exe", [...PS, this.helper, "watch"], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    let buf = "";
    await new Promise<void>((resolve, reject) => {
      child.stdout.on("data", (b: Buffer) => {
        buf += b.toString("utf8");
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
          try { const e = JSON.parse(line); if (e.t === "ready") resolve(); else onEvent(e); } catch { /* not a line of ours */ }
        }
      });
      child.on("exit", () => reject(new InputUnavailable("The keyboard and mouse could not be watched.")));
    });
    return { stop: () => child.kill() };
  }
  async confirm(req: ConfirmRequest) {
    const v = await this.h<{ ok: boolean }>(["confirm"], { input: JSON.stringify(req), timeoutMs: 130000 });
    return v ? v.ok : null;
  }
  async notify(title: string, body: string) { void title; void body; }
  async permissions(): Promise<Record<Permission, boolean | null>> { return { accessibility: true, screen: true, automation: null, microphone: null }; }
  async capabilities(): Promise<Capability[]> {
    return [
      { what: "preview", available: false, detail: "Windows support is a preview: written against the same interface as macOS, not yet run on a real machine." },
      this.helper ? { what: "helper", available: true, detail: "The PowerShell helper is present." } : { what: "helper", available: false, detail: "The Windows helper (helper.ps1) is missing." },
      { what: "private_windows", available: false, detail: "Private windows are not detected on Windows yet: add your browser to hidden apps if you browse privately." },
    ];
  }
}
