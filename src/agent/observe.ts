/**
 * One look at the screen, made safe to send to a model:
 *
 *   - every window of a hidden application, and every application showing a private or incognito window, is left
 *     out of the picture;
 *   - no picture and no elements when the application in front is hidden, or its window is private;
 *   - no picture while a password field has the keyboard; a password field's value is never read;
 *   - what could not be read is said, in plain words, so the model knows what it is missing.
 */
import { appIn, type Policy } from "../policy.ts";
import { CaptureUnavailable, type Element, type Focused, type Frame, type Front, type Platform } from "../platform/types.ts";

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
  at: number;
};

export async function observe(platform: Platform, policy: Policy, opts: { maxWidth?: number; maxElements?: number; picture?: boolean } = {}): Promise<Observation> {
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
