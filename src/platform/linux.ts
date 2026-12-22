/**
 * Linux (PREVIEW: written against the same interface as macOS, not yet run on a real machine). X11 first.
 *
 *   xdotool              the application in front, clicks, typing (text on standard input), keys, scrolling
 *   xprintidle           idle time
 *   import (ImageMagick) a picture of the screen; hidden applications' windows are painted over with `convert`
 *   python3 + AT-SPI     elements, the focused element, password fields (native/linux/atspi.py)
 *   xinput test-xi2      the person's keyboard and mouse (Esc twice), with xdotool's own XTEST device left out
 *   zenity               the confirm window
 *
 * On Wayland most of this is not allowed by the compositor; `jarvis doctor` says which readings are missing.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { parseJson, toElements } from "./macos.ts";
import { realSys, type Sys } from "./run.ts";
import { resourcesDir } from "../paths.ts";
import { CaptureUnavailable, InputUnavailable, normalizeCombo, type Background, type Capability, type ConfirmRequest, type Element, type Focused, type Frame, type Front, type InputEvent, type Permission, type Platform, type Watcher, type WindowTarget } from "./types.ts";

const XKEYS: Record<string, string> = { cmd: "ctrl", ctrl: "ctrl", alt: "alt", shift: "shift", enter: "Return", esc: "Escape", tab: "Tab", space: "space", backspace: "BackSpace", delete: "BackSpace", forwarddelete: "Delete", left: "Left", right: "Right", up: "Up", down: "Down", home: "Home", end: "End", pageup: "Prior", pagedown: "Next" };
export const xdotoolCombo = (combo: string) => normalizeCombo(combo).split("+").map((p) => XKEYS[p] ?? p).join("+");

/** `xinput list --short` lines: the ids of the XTEST devices, which carry xdotool's own events. */
export function xtestIds(list: string): Set<string> {
  const ids = new Set<string>();
  for (const line of list.split("\n")) if (/XTEST/i.test(line)) { const m = /id=(\d+)/.exec(line); if (m) ids.add(m[1]!); }
  return ids;
}

function atspiScript(): string | null {
  const c = [join(dirname(process.execPath), "atspi.py")];
  const res = resourcesDir();
  if (res) c.push(join(res, "..", "native", "linux", "atspi.py"));
  return c.find((p) => existsSync(p)) ?? null;
}

export class Linux implements Platform {
  readonly name = "linux" as const;
  readonly preview = true;
  private readonly sys: Sys;
  constructor(sys: Sys = realSys) { this.sys = sys; }

  private async atspi<T>(args: string[]): Promise<T | null> {
    const s = atspiScript();
    if (!s) return null;
    const r = await this.sys.run("python3", [s, ...args], { timeoutMs: 5000 });
    const v = parseJson<T & { error?: string }>(r.out);
    return r.ok && v && !(v as { error?: string }).error ? v : null;
  }

  /** Working in a window that is not in front, through AT-SPI's actions. PREVIEW: not yet run on a real desktop. */
  readonly background: Background = {
    target: async (app) => { const v = await this.atspi<WindowTarget & { app: string | null }>(["target", app]); return v?.app ? { app: v.app, pid: v.pid, window: v.window ?? null, frame: v.frame ?? null, inFront: v.inFront === true } : null; },
    capture: async (t, opts) => {
      // X11 gives a covered window's pixels with whatever is over it: only the window in front is pictured.
      if (!t.inFront || !t.frame) throw new CaptureUnavailable("Linux gives no picture of a window behind others, so only its controls are sent.");
      return this.picture(opts, t.frame);
    },
    elements: async (t, opts) => { const v = await this.atspi<{ elements: unknown }>(["window-elements", String(t.pid), String(opts.max)]); return v ? toElements(v.elements) : null; },
    press: (t, el) => this.quietly("press", { pid: t.pid, path: el.path, role: el.role, label: el.label }),
    setText: (t, el, text, how) => this.quietly("set", { pid: t.pid, path: el.path, role: el.role, label: el.label, text, how, secure: el.secure === true }),
    start: (app) => this.openApp(app),
    raise: async (t) => { const pid = t.pid ?? (await this.background.target(t.app))?.pid; if (pid) await this.sys.run("xdotool", ["search", "--onlyvisible", "--pid", String(pid), "windowactivate"], { timeoutMs: 3000 }); },
  };
  private async quietly(cmd: string, input: Record<string, unknown>) {
    const s = atspiScript();
    if (!s) throw new InputUnavailable("The accessibility helper is missing.");
    const r = await this.sys.run("python3", [s, cmd], { input: JSON.stringify(input), timeoutMs: 8000 });
    const v = parseJson<{ ok?: boolean; error?: string }>(r.out);
    if (!v?.ok) throw new InputUnavailable(v?.error ?? "That could not be done in the background.");
  }

  async foreground(): Promise<Front | null> {
    const r = await this.sys.run("xdotool", ["getactivewindow", "getwindowpid"]);
    const pid = Number(r.out.trim());
    if (!r.ok || !pid) return null;
    const comm = await this.sys.run("cat", [`/proc/${pid}/comm`]);
    const app = comm.out.trim();
    return app ? { app, pid, privateWindow: null, domain: null } : null;
  }
  async idleSeconds() {
    const r = await this.sys.run("xprintidle", []);
    return r.ok ? Math.floor(Number(r.out.trim()) / 1000) || 0 : 0;
  }
  async screen() {
    const r = await this.sys.run("xdotool", ["getdisplaygeometry"]);
    const [w, h] = r.out.trim().split(/\s+/).map(Number);
    return r.ok && w && h ? { w, h } : null;
  }
  async privateApps() { return [] as string[]; }
  async capture(opts: { hiddenApps: readonly string[]; maxWidth: number }): Promise<Frame> { return this.picture(opts, null); }
  private async picture(opts: { hiddenApps: readonly string[]; maxWidth: number }, part: { x: number; y: number; w: number; h: number } | null): Promise<Frame> {
    const dir = mkdtempSync(join(tmpdir(), "jarvis-frame-"));
    const raw = join(dir, "raw.png"), out = join(dir, "frame.jpg");
    try {
      const scr = await this.screen();
      if (!scr) throw new CaptureUnavailable("The screen size could not be read (is this an X11 session?).");
      const r = await this.sys.run("import", ["-window", "root", raw], { timeoutMs: 10000 });
      if (!r.ok) throw new CaptureUnavailable(r.missing ? "ImageMagick's import is not installed, so no picture can be taken." : "The screen could not be captured.");
      const draws: string[] = [];
      for (const app of opts.hiddenApps) {
        const ids = (await this.sys.run("xdotool", ["search", "--onlyvisible", "--class", app])).out.split(/\s+/).filter(Boolean);
        for (const id of ids) {
          const g = (await this.sys.run("xdotool", ["getwindowgeometry", "--shell", id])).out;
          const v = (k: string) => Number(new RegExp(`${k}=(\\d+)`).exec(g)?.[1] ?? NaN);
          if ([v("X"), v("Y"), v("WIDTH"), v("HEIGHT")].every(Number.isFinite)) draws.push("-draw", `rectangle ${v("X")},${v("Y")} ${v("X") + v("WIDTH")},${v("Y") + v("HEIGHT")}`);
        }
      }
      const size = part ? { w: Math.round(part.w), h: Math.round(part.h) } : scr;
      const width = Math.min(opts.maxWidth, size.w);
      const c = await this.sys.run("convert", [raw, "-fill", "black", ...draws, ...(part ? ["-crop", `${size.w}x${size.h}+${Math.max(0, Math.round(part.x))}+${Math.max(0, Math.round(part.y))}`, "+repage"] : []), "-resize", `${width}x`, "-quality", "72", out], { timeoutMs: 10000 });
      if (!c.ok) throw new CaptureUnavailable("The picture could not be prepared (ImageMagick's convert).");
      return { bytes: readFileSync(out), mime: "image/jpeg", width, height: Math.round(size.h * (width / size.w)), screen: size };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  async elements(opts: { max: number }): Promise<Element[] | null> {
    const v = await this.atspi<{ elements: unknown }>(["elements", String(opts.max)]);
    return v ? toElements(v.elements) : null;
  }
  async elementAt(x: number, y: number) {
    const v = await this.atspi<{ element: unknown }>(["element-at", String(x), String(y)]);
    return v?.element ? toElements([v.element])[0] ?? null : null;
  }
  async focused(): Promise<Focused | null> { return this.atspi<Focused>(["focused"]); }
  async secureInput() { return (await this.focused())?.secure === true; }
  private async x(args: string[], input?: string) {
    const r = await this.sys.run("xdotool", args, { input, timeoutMs: 15000 });
    if (!r.ok) throw new InputUnavailable(r.missing ? "xdotool is not installed." : "The input was not accepted.");
  }
  /** Key-ups for every modifier and button-ups for the mouse; xdotool presses nothing here. */
  static readonly RELEASE = ["keyup", "ctrl", "alt", "shift", "super", "mouseup", "1", "mouseup", "3"];
  async releaseAll(_reason: string) { await this.sys.run("xdotool", Linux.RELEASE, { timeoutMs: 3000 }); }
  releaseAllSync(_reason: string) {
    try { spawnSync("xdotool", Linux.RELEASE, { timeout: 2000, stdio: "ignore" }); } catch { /* on the way out */ }
  }
  async click(x: number, y: number, o: { button: "left" | "right"; count: number }) {
    await this.x(["mousemove", String(Math.round(x)), String(Math.round(y)), "click", "--repeat", String(o.count), o.button === "right" ? "3" : "1"]);
  }
  /** `type --file -` reads the text from standard input, never from the arguments. */
  async type(text: string) { await this.x(["type", "--file", "-"], text); }
  async key(combo: string) { await this.x(["key", xdotoolCombo(combo)]); }
  async scroll(dx: number, dy: number) {
    if (dy) await this.x(["click", "--repeat", String(Math.abs(dy)), dy > 0 ? "5" : "4"]);
    if (dx) await this.x(["click", "--repeat", String(Math.abs(dx)), dx > 0 ? "7" : "6"]);
  }
  async openApp(name: string) {
    const child = spawn("gtk-launch", [name], { stdio: "ignore", detached: true });
    child.on("error", () => {});
    child.unref();
  }
  async point(x: number, y: number, text: string) {
    spawn("notify-send", ["Jarvis", `${text} (at ${Math.round(x)}, ${Math.round(y)})`], { stdio: "ignore", detached: true }).on("error", () => {}).unref();
  }
  async watch(onEvent: (e: InputEvent) => void): Promise<Watcher> {
    const xtest = xtestIds((await this.sys.run("xinput", ["list", "--short"])).out);
    const child = spawn("xinput", ["test-xi2", "--root"], { stdio: ["ignore", "pipe", "ignore"] });
    let buf = "", event = "", device = "", lastEsc = 0, lastMouse = 0;
    child.stdout.on("data", (b: Buffer) => {
      buf += b.toString("utf8");
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
        const ev = /^EVENT type \d+ \((\w+)\)/.exec(line);
        if (ev) { event = ev[1]!; device = ""; continue; }
        const dev = /device:\s*(\d+)/.exec(line);
        if (dev) { device = dev[1]!; continue; }
        const det = /detail:\s*(\d+)/.exec(line);
        if (!det || xtest.has(device)) continue;
        const now = Date.now();
        if (event === "RawKeyPress") {
          if (det[1] === "9") { if (now - lastEsc < 700) { onEvent({ t: "stop" }); lastEsc = 0; } else lastEsc = now; }
          onEvent({ t: "input", kind: "key" });
        } else if (/RawButtonPress|RawMotion/.test(event) && now - lastMouse > 500) {
          lastMouse = now;
          onEvent({ t: "input", kind: "mouse" });
        }
      }
    });
    await new Promise<void>((resolve, reject) => {
      child.on("error", () => reject(new InputUnavailable("xinput is not installed, so the keyboard and mouse cannot be watched.")));
      setTimeout(resolve, 300);
    });
    return { stop: () => child.kill() };
  }
  async confirm(req: ConfirmRequest) {
    const r = await this.sys.run("zenity", ["--question", "--title", "Jarvis is waiting for you", "--ok-label", req.allowLabel ?? "Allow once", "--cancel-label", "Not now", "--text", `${req.title}\n\n${req.action}${req.details ? `\n\n${req.details}` : ""}\n\n${req.reason}`, "--no-markup"], { timeoutMs: 130000 });
    if (r.missing) return null;
    return r.ok;
  }
  async notify(title: string, body: string) { await this.sys.run("notify-send", [title, body]); }
  async permissions(): Promise<Record<Permission, boolean | null>> { return { accessibility: null, screen: null, automation: null, microphone: null }; }
  async capabilities(): Promise<Capability[]> {
    const tools = ["xdotool", "xprintidle", "import", "convert", "xinput", "python3", "zenity"];
    const wayland = (this.sys.env.XDG_SESSION_TYPE ?? "") === "wayland";
    return [
      { what: "preview", available: false, detail: "Linux support is a preview: written against the same interface as macOS, not yet run on a real machine." },
      ...(wayland ? [{ what: "session", available: false, detail: "This is a Wayland session: input and screen capture through X11 tools are mostly refused. An X11 session works best." }] : []),
      ...tools.map((t) => (this.sys.has(t) ? { what: t, available: true, detail: `${t} is installed.` } : { what: t, available: false, detail: `${t} is not installed.` })),
    ];
  }
}
