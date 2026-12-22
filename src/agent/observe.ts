/**
 * One look at the screen, made safe to send to a model:
 *
 *   - every window of a hidden application, and every application showing a private or incognito window, is left
 *     out of the picture;
 *   - no picture and no elements when the application in front is hidden, or its window is private;
 *   - no picture while a password field has the keyboard; a password field's value is never read;
 *   - what could not be read is said, in plain words, so the model knows what it is missing.
 *
 * Where the platform can work in the background, the look is at one window only: the one Jarvis works in, captured on
 * its own even behind other windows, with its own elements. The rest of the person's screen is not in it.
 */
import { appIn, type Policy } from "../policy.ts";
import { isOwn, sameApp } from "./names.ts";
import { CaptureUnavailable, SUPPORTED_BROWSERS, type Element, type Focused, type Frame, type Front, type Platform, type WindowTarget } from "../platform/types.ts";

export type Observation = {
  front: Front | null;
  focused: Focused | null;
  secureInput: boolean;
  frame: Frame | null;
  elements: Element[] | null;
  /** Picture pixels per screen point (1 when there is no picture). */
  scale: number;
  screen: { w: number; h: number } | null;
  notes: string[];
  /** The open windows, by application (never a title), hidden applications left out. */
  windows?: { app: string; count: number }[];
  /** The one window this look is at, when Jarvis works in the background. `screen` is then the window's own size. */
  target?: WindowTarget | null;
  at: number;
};

/** A look at one application's window, by name; the application in front when no name is given. */
async function observeWindow(platform: Platform, policy: Policy, app: string | null, opts: { maxWidth?: number; maxElements?: number; picture?: boolean }): Promise<Observation> {
  const bg = platform.background!;
  const notes: string[] = [];
  const [front, focused, secureInput, listed] = await Promise.all([platform.foreground(), platform.focused(), platform.secureInput(), platform.windowsByApp?.().catch(() => null) ?? null]);
  const name = app ?? front?.app ?? null;
  const windows = listed?.filter((w) => !appIn(w.app, policy.hiddenApps) && !isOwn(w.app));
  const base = { front, focused, secureInput, frame: null, elements: null, scale: 1, screen: null, notes, at: Date.now(), ...(windows ? { windows } : {}) };
  if (!name) { notes.push("Jarvis cannot tell which application to look at. Name one with look."); return { ...base, target: null }; }
  if (appIn(name, policy.hiddenApps)) { notes.push(`${name} is hidden by your policy, so nothing from it is sent.`); return { ...base, target: null }; }
  if (isOwn(name)) { notes.push("Jarvis does not look at its own windows. Name another application with look."); return { ...base, target: null }; }
  const target = await bg.target(name);
  if (!target) { notes.push(`${name} is not open. Use start to open it in the background.`); return { ...base, target: null }; }
  // The policy is checked again on the name the system gives: "Word" may have found "Microsoft Word".
  if (appIn(target.app, policy.hiddenApps) || isOwn(target.app)) { notes.push(`${target.app} is hidden from Jarvis, so nothing from it is sent.`); return { ...base, target: null }; }
  const isBrowser = platform.name === "fake" || (SUPPORTED_BROWSERS[platform.name] ?? []).some((b) => sameApp(b, target.app));
  const isPrivate = (target.inFront && front?.privateWindow === true) || (isBrowser && (await platform.privateApps()).some((a) => sameApp(a, target.app)));
  if (isPrivate) { notes.push(`${target.app} has a private or incognito window open, so nothing from it is sent.`); return { ...base, target: null }; }
  if (!target.window && !target.frame) { notes.push(`${target.app} is open but has no window. A menu item such as "File > New" may make one.`); return { ...base, target }; }

  let elements = await bg.elements(target, { max: opts.maxElements ?? 200 });
  if (elements === null) notes.push("The window's elements could not be read (accessibility is not allowed or not available).");
  else elements = elements.map((e) => (e.secure ? { ...e, value: undefined } : e));
  let frame: Frame | null = null;
  const password = (elements ?? []).some((e) => e.secure && e.focused) || (target.inFront && (secureInput || focused?.secure === true));
  if (opts.picture === false) { /* no picture asked for */ }
  else if (password) notes.push("A password field has the keyboard there, so no picture of the window is sent.");
  else {
    try { frame = await bg.capture(target, { maxWidth: opts.maxWidth ?? 1280, hiddenApps: policy.hiddenApps }); }
    catch (e) { notes.push(e instanceof CaptureUnavailable ? e.message : "The window could not be captured."); }
  }
  const size = target.frame ? { w: target.frame.w, h: target.frame.h } : null;
  return { ...base, elements, frame, target, screen: size, scale: frame && size ? frame.width / size.w : 1 };
}

export async function observe(platform: Platform, policy: Policy, opts: { maxWidth?: number; maxElements?: number; picture?: boolean; app?: string | null } = {}): Promise<Observation> {
  // `app` given (or null for the one in front): the look is at that window alone.
  if (platform.background && opts.app !== undefined) return observeWindow(platform, policy, opts.app, opts);
  const notes: string[] = [];
  const [front, focused, secureInput, screen] = await Promise.all([platform.foreground(), platform.focused(), platform.secureInput(), platform.screen()]);
  const hiddenFront = appIn(front?.app, policy.hiddenApps);
  const privateFront = front?.privateWindow === true;
  const password = secureInput || focused?.secure === true;
  let frame: Frame | null = null;
  let elements: Element[] | null = null;

  if (hiddenFront) notes.push(`The application in front (${front!.app}) is hidden by your policy, so nothing from it is sent.`);
  else if (privateFront) notes.push("A private or incognito window is in front, so nothing from it is sent.");
  else {
    elements = await platform.elements({ max: opts.maxElements ?? 150 });
    if (elements === null) notes.push("The screen's elements could not be read (accessibility is not allowed or not available).");
    else elements = elements.map((e) => (e.secure ? { ...e, value: undefined } : e));
  }

  if (opts.picture === false) {
    // No picture asked for.
  } else if (hiddenFront || privateFront) {
    // Said above.
  } else if (password) {
    notes.push("A password field has the keyboard, so no picture of the screen is sent.");
  } else {
    try {
      const privateApps = await platform.privateApps();
      frame = await platform.capture({ hiddenApps: [...policy.hiddenApps, ...privateApps], maxWidth: opts.maxWidth ?? 1280 });
      if (privateApps.length) notes.push(`${privateApps.join(", ")} ${privateApps.length === 1 ? "has" : "have"} a private window open, so ${privateApps.length === 1 ? "it is" : "they are"} left out of the picture.`);
    } catch (e) {
      notes.push(e instanceof CaptureUnavailable ? e.message : "The screen could not be captured.");
    }
  }
  const scr = frame?.screen ?? screen;
  const scale = frame && scr ? frame.width / scr.w : 1;
  const listed = await platform.windowsByApp?.().catch(() => null);
  const windows = listed?.filter((w) => !appIn(w.app, policy.hiddenApps));
  return { front, focused, secureInput, frame, elements, scale, screen: scr ?? null, notes, at: Date.now(), ...(windows ? { windows } : {}) };
}

/** The element's center, in screen points. */
export const center = (e: Element) => ({ x: e.x + e.w / 2, y: e.y + e.h / 2 });
