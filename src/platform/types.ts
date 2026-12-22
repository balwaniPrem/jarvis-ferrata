/**
 * What Jarvis asks of an operating system. This interface is the whole surface; macOS, Windows and Linux each
 * implement all of it in the file beside this one, and tests use the fake in fake.ts.
 *
 * Nothing here returns what the person types, what is on the clipboard or what a window is called, and nothing may
 * be added that does. The one exception is a "show it once" recording the person starts with typed-text capture
 * turned on, and that is said to them when it starts (teach/record.ts).
 */
export type PlatformName = "macos" | "windows" | "linux" | "fake";

export type Front = {
  /** The application in front, by name. */
  app: string;
  bundleId?: string | null;
  pid?: number | null;
  /** The active site's domain when the application is a supported browser and the domain could be read. */
  domain?: string | null;
  /** Whether the window in front is a private or incognito one. Null when that cannot be known here. */
  privateWindow: boolean | null;
};

/** One element on screen, from accessibility. Frames are in screen points. */
export type Element = {
  id: number;
  role: string;
  /** A button's label, a field's placeholder or name. Never a window's title. */
  label: string;
  /** A field's current value. Always empty for a password field. */
  value?: string;
  x: number; y: number; w: number; h: number;
  enabled?: boolean;
  focused?: boolean;
  /** A password field. Its value is never read. */
  secure?: boolean;
  app?: string;
};

export type Focused = { role: string; label: string; secure: boolean; app: string | null };

export type Frame = {
  /** The image, PNG or JPEG. */
  bytes: Buffer;
  mime: "image/png" | "image/jpeg";
  /** The image's size in pixels. */
  width: number;
  height: number;
  /** The screen's size in points. A point is width/screen.w pixels wide in the image. */
  screen: { w: number; h: number };
};

export type InputEvent =
  /** The person used the keyboard or the mouse (never which key, never where). */
  | { t: "input"; kind: "key" | "mouse" | "move" }
  /** Esc pressed twice within the window: stop everything. */
  | { t: "stop" }
  /** For a "show it once" recording only. */
  | { t: "click"; x: number; y: number; button: "left" | "right"; app: string | null; element: { role: string; label: string } | null }
  | { t: "shortcut"; combo: string; app: string | null }
  | { t: "typed"; chars: number; text?: string; app: string | null; secure: boolean }
  | { t: "app"; app: string };

export type Watcher = { stop(): void };

export type Permission = "accessibility" | "screen" | "automation" | "microphone";
export type Capability = { what: string; available: boolean; detail: string };

export type ConfirmRequest = {
  title: string;
  body: string;
  /** What the agent wants to do, in plain words, e.g. `Click "Send" in Mail`. */
  action: string;
  reason: string;
  allowLabel?: string;
  denyLabel?: string;
  /** "pause": Jarvis stopped for the person; "confirm": an action waits for a yes. */
  voiceEligible?: boolean;
  kind?: "confirm" | "pause";
};

/** The screen could not be captured; the message says why and what the person can do. */
export class CaptureUnavailable extends Error {}
/** Acting on the screen is not possible here; the message says why. */
export class InputUnavailable extends Error {}

export interface Platform {
  readonly name: PlatformName;
  /** Whether this platform has been run on real machines. Windows and Linux are preview until they are. */
  readonly preview: boolean;
  foreground(): Promise<Front | null>;
  idleSeconds(): Promise<number>;
  /** The main screen's size in points. */
  screen(): Promise<{ w: number; h: number } | null>;
  /** A picture of the main screen, leaving out every window of the hidden applications. */
  capture(opts: { hiddenApps: readonly string[]; maxWidth: number }): Promise<Frame>;
  /**
   * Applications showing a private or incognito window right now. Every picture leaves these out whole, so a private
   * window is never sent to a model, in front or behind.
   */
  privateApps(): Promise<string[]>;
  /** The windows on screen, counted by application. Never a window's title. Optional. */
  windowsByApp?(): Promise<{ app: string; count: number }[] | null>;
  /** Elements of the window in front, or null when accessibility is not available. */
  elements(opts: { max: number }): Promise<Element[] | null>;
  elementAt(x: number, y: number): Promise<Element | null>;
  focused(): Promise<Focused | null>;
  /** Whether the system reports secure text entry (a password field anywhere has the keyboard). */
  secureInput(): Promise<boolean>;
  /**
   * Let go of every modifier, key and mouse button Jarvis may have pressed. Sends key-ups and button-ups only, never a
   * press, so it is safe at any time. Called on stop, Esc twice, any error, a signal, a crash and quit.
   */
  releaseAll(reason: string): Promise<void>;
  /** The same, synchronously, for exit paths where nothing can be awaited (a signal, an uncaught error, exit). */
  releaseAllSync(reason: string): void;
  /** Whether the front window has unsaved changes; null when it cannot be told. Never the window's title. Optional. */
  frontEdited?(): Promise<boolean | null>;
  click(x: number, y: number, opts: { button: "left" | "right"; count: number }): Promise<void>;
  type(text: string): Promise<void>;
  key(combo: string): Promise<void>;
  scroll(dx: number, dy: number): Promise<void>;
  openHomepage?(app: string, host: string): Promise<void>;
  openApp(name: string): Promise<void>;
  /** Show where something is, without acting (Guide mode). */
  point(x: number, y: number, text: string): Promise<void>;
  /**
   * Watch the person's keyboard and mouse. Jarvis's own events are told apart and never reported. With `record`, the
   * stream also carries clicks (with the element under them), shortcuts, and typed-character counts, and the typed
   * text itself only when `captureText` is true.
   */
  watch(onEvent: (e: InputEvent) => void, opts?: { record?: boolean; captureText?: boolean }): Promise<Watcher>;
  /** Ask the person in a window of Jarvis's own. True only when they allow it; null when no window can be shown. */
  confirm(req: ConfirmRequest): Promise<boolean | null>;
  notify(title: string, body: string): Promise<void>;
  permissions(): Promise<Record<Permission, boolean | null>>;
  /** Ask the system for a permission with its own prompt, where it has one. Optional: preview platforms have none. */
  requestPermission?(what: "accessibility" | "screen"): Promise<void>;
  capabilities(): Promise<Capability[]>;
}

export const SUPPORTED_BROWSERS: Record<Exclude<PlatformName, "fake">, readonly string[]> = {
  macos: ["Safari", "Google Chrome", "Microsoft Edge", "Brave Browser", "Arc"],
  windows: ["Google Chrome", "Microsoft Edge", "Firefox", "Brave Browser"],
  linux: ["Google Chrome", "Chromium", "Firefox", "Microsoft Edge", "Brave Browser"],
};

/** The domain of an address, and nothing else: no path, no query, no fragment, no sign-in details. */
export function domainOf(address: string | null | undefined): string | null {
  if (!address) return null;
  try {
    const u = new URL(address.trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return u.hostname.replace(/^www\./, "").toLowerCase() || null;
  } catch { return null; }
}

/** A key combination in Jarvis's words: `cmd+shift+t`, `enter`, `esc`. Lowercase, modifiers first, sorted. */
export function normalizeCombo(combo: string): string {
  const alias: Record<string, string> = { command: "cmd", "⌘": "cmd", super: "cmd", win: "cmd", meta: "cmd", control: "ctrl", option: "alt", opt: "alt", "⌥": "alt", "⇧": "shift", return: "enter", escape: "esc", del: "delete", backspace: "backspace", spacebar: "space" };
  const mods = ["cmd", "ctrl", "alt", "shift", "fn"];
  const parts = combo.toLowerCase().split(/\s*\+\s*/).map((p) => alias[p.trim()] ?? p.trim()).filter(Boolean);
  const m = mods.filter((x) => parts.includes(x));
  const rest = parts.filter((p) => !mods.includes(p));
  return [...m, ...rest].join("+");
}
