/**
 * A pretend computer, for tests and for trying Jarvis where nothing should be touched. It records every action it is
 * asked to take and never touches a real screen, keyboard or mouse.
 */
import { appendFileSync } from "node:fs";
import type { Background, Capability, ConfirmRequest, Element, Focused, Frame, Front, InputEvent, Permission, Platform, Watcher, WindowTarget } from "./types.ts";

export type FakeAction = { op: string; args: unknown[] };

export class FakePlatform implements Platform {
  readonly name = "fake" as const;
  readonly preview = false;
  front: Front | null = { app: "TextEdit", privateWindow: false, domain: null };
  focus: Focused | null = { role: "AXTextArea", label: "", secure: false, app: "TextEdit" };
  secure = false;
  idle = 0;
  screenSize = { w: 1000, h: 800 };
  frameWidth = 500;
  canCapture = true;
  canWatch = true;
  els: Element[] = [
    { id: 1, role: "AXButton", label: "Send", x: 100, y: 100, w: 80, h: 30 },
    { id: 2, role: "AXButton", label: "Bold", x: 200, y: 100, w: 40, h: 30 },
    { id: 3, role: "AXTextArea", label: "Body", x: 50, y: 200, w: 800, h: 400 },
    { id: 4, role: "AXTextField/AXSecureTextField", label: "Password", x: 50, y: 650, w: 300, h: 30, secure: true },
  ];
  privates: string[] = [];
  actions: FakeAction[] = [];
  captures: { hiddenApps: readonly string[] }[] = [];
  confirms: ConfirmRequest[] = [];
  /** What confirm() answers. */
  confirmAnswer: boolean | null = true;
  listeners: ((e: InputEvent) => void)[] = [];
  /** Called after each action, so a test can change the screen or press keys. */
  afterAction?: (a: FakeAction, p: FakePlatform) => void;

  /** Unsaved changes in the front window, for the gate. */
  edited: boolean | null = null;
  /** Milliseconds each typed character takes (tests that stop Jarvis part way through typing). */
  typeDelayMs = 0;
  /**
   * The fake event sink: when set (or JARVIS_FAKE_SINK names a file), every event is also written there as a line, at
   * once and synchronously, so a test can read what happened even after the process was killed.
   */
  sink: string | null = process.env.JARVIS_FAKE_SINK ?? null;

  private record(op: string, ...args: unknown[]) {
    const a = { op, args };
    this.actions.push(a);
    if (this.sink) appendFileSync(this.sink, JSON.stringify(a) + "\n");
    this.afterAction?.(a, this);
  }
  emit(e: InputEvent) { for (const l of this.listeners) l(e); }

  async foreground() { return this.front; }
  async idleSeconds() { return this.idle; }
  async screen() { return this.screenSize; }
  async privateApps() { return this.privates; }
  async capture(opts: { hiddenApps: readonly string[]; maxWidth: number }): Promise<Frame> {
    this.captures.push({ hiddenApps: [...opts.hiddenApps] });
    if (!this.canCapture) throw new (await import("./types.ts")).CaptureUnavailable("Screen recording is not allowed.");
    const scale = this.frameWidth / this.screenSize.w;
    return { bytes: Buffer.from("fake-jpeg"), mime: "image/jpeg", width: this.frameWidth, height: Math.round(this.screenSize.h * scale), screen: this.screenSize };
  }
  async elements() { return this.els.map((e) => ({ ...e })); }
  async elementAt(x: number, y: number) { return this.els.find((e) => x >= e.x && x <= e.x + e.w && y >= e.y && y <= e.y + e.h) ?? null; }
  async focused() { return this.focus; }
  async secureInput() { return this.secure; }
  async click(x: number, y: number, o: { button: "left" | "right"; count: number }) { this.record("click", x, y, o.button, o.count); }
  async type(text: string) {
    if (!this.typeDelayMs) { this.record("type", text); return; }
    // Key by key, like a real keyboard, so a test can stop it in the middle.
    for (const ch of text) { this.record("key-down", ch); await new Promise((r) => setTimeout(r, this.typeDelayMs)); this.record("key-up", ch); }
  }
  /** Every release-all, with its reason. Kept apart from `actions`: letting go is not an action on the screen. */
  releases: string[] = [];
  private released(reason: string) {
    this.releases.push(reason);
    if (this.sink) appendFileSync(this.sink, JSON.stringify({ op: "release-all", args: [reason] }) + "\n");
  }
  async releaseAll(reason: string) { this.released(reason); }
  releaseAllSync(reason: string) { this.released(reason); }
  async frontEdited() { return this.edited; }
  async key(combo: string) { this.record("key", combo); }
  async scroll(dx: number, dy: number) { this.record("scroll", dx, dy); }
  async openApp(name: string) { this.record("open", name); this.front = { app: name, privateWindow: false, domain: null }; }
  async point(x: number, y: number, text: string) { this.record("point", x, y, text); }
  async watch(onEvent: (e: InputEvent) => void): Promise<Watcher> {
    if (!this.canWatch) throw new Error("watching is not allowed");
    this.listeners.push(onEvent);
    return { stop: () => { this.listeners = this.listeners.filter((l) => l !== onEvent); } };
  }
  async confirm(req: ConfirmRequest) { this.confirms.push(req); return this.confirmAnswer; }
  async notify() {}
  async permissions(): Promise<Record<Permission, boolean | null>> { return { accessibility: true, screen: true, automation: true, microphone: null }; }
  async capabilities(): Promise<Capability[]> { return [{ what: "fake", available: true, detail: "A pretend computer: nothing real is touched." }]; }
}

export type FakeWindow = { els: Element[]; menus?: string[][]; open?: boolean };

/**
 * A pretend computer where Jarvis can work in the background: each application has its own window, one is in front, and
 * using the mouse, using the keyboard and bringing something forward are recorded apart from background steps.
 */
export class BackgroundFakePlatform extends FakePlatform {
  /** Windows by application. The first look at one gives its elements their paths. */
  wins: Record<string, FakeWindow> = {
    TextEdit: { els: this.els },
    Mail: { els: [
      { id: 1, role: "AXButton", label: "Send", x: 100, y: 100, w: 80, h: 30 },
      { id: 2, role: "AXTextField", label: "Subject", x: 100, y: 150, w: 400, h: 24 },
      { id: 3, role: "AXTextArea", label: "Body", value: "already here", x: 100, y: 200, w: 600, h: 300 },
      { id: 4, role: "AXButton", label: "", x: 10, y: 10, w: 20, h: 20 },
      { id: 5, role: "AXButton", label: "Get Mail", x: 40, y: 10, w: 60, h: 20 },
    ] },
  };
  scripts: { source: string; input: unknown }[] = [];
  scriptAnswer = '{"ok":true}';
  shortcutNames: string[] = [];
  raised: string[] = [];
  private note(op: string, ...args: unknown[]) { const a = { op, args }; this.actions.push(a); this.afterAction?.(a, this); }
  readonly background: Background = {
    target: async (app) => {
      const name = Object.keys(this.wins).find((k) => k.toLowerCase() === app.toLowerCase());
      if (!name) return null;
      const w = this.wins[name]!;
      const t: WindowTarget = { app: name, pid: 100 + Object.keys(this.wins).indexOf(name), window: w.open === false ? null : 1, frame: w.open === false ? null : { x: 20, y: 40, w: 1000, h: 800 }, inFront: this.front?.app === name };
      return t;
    },
    capture: async (t, o) => ({ ...(await this.capture({ hiddenApps: [], maxWidth: o.maxWidth })), bytes: Buffer.from(`window of ${t.app}`), thumb: Buffer.from("thumb") }),
    elements: async (t) => this.wins[t.app]!.els.map((e, i) => ({ ...e, app: t.app, path: String(i) })),
    press: async (t, el) => { this.note("ax-press", t.app, el.label); },
    setText: async (t, el, text, how) => { this.note("ax-set", t.app, el.label, text, how); },
    menu: async (t, path) => { this.note("ax-menu", t.app, ...path); },
    start: async (app) => { this.wins[app] ??= { els: [] }; this.note("start", app); },
    raise: async (t) => { this.raised.push(t.app); this.front = { app: t.app, privateWindow: false, domain: null }; },
    script: async (source, input) => { this.scripts.push({ source, input }); this.note("script"); return this.scriptAnswer; },
    openAddress: async (url, app) => { this.note("address", url, app); },
    shortcuts: async () => this.shortcutNames,
    runShortcut: async (name, input) => { this.note("shortcut", name, input); return "ran"; },
  };
}
