/**
 * One command, through the gate, then run: decide → execute → settle, each phase written to the action log under the
 * action's idempotency key. A key already executed is never executed again (a retried request, a resumed run).
 * The agent loop, the MCP server and a replayed recording all act through here and nowhere else.
 */
import { createHash } from "node:crypto";
import { NEEDS_SCREEN, describe, type Command, type Target } from "./commands.ts";
import { APP_ACTIONS, runAction } from "../apps/catalog.ts";
import type { McpHub } from "../mcp/client.ts";
import { sameApp } from "./names.ts";
import { decide, findCommand, keyCheck, leaveKinds, wordKinds, type Mode, type Verdict } from "./gate.ts";
import { center, type Observation } from "./observe.ts";
import { runAllowed } from "./run-command.ts";
import type { Policy } from "../policy.ts";
import type { Store } from "../activity/store.ts";
import type { Background, ConfirmRequest, Element, Focused, Front, Platform } from "../platform/types.ts";
import { releaseQuietly } from "./release.ts";

export { sameApp } from "./names.ts";

/** Ask the person. True only when they allowed it; "idle" when they allowed it for once they stop using the computer. */
export type Asker = (req: ConfirmRequest) => Promise<boolean | "idle">;

export type ActContext = {
  platform: Platform;
  policy: Policy;
  store: Store;
  mode: Mode;
  ask: Asker;
  obs: Observation | null;
  task: string;
  requestedText?: string;
  step: number;
  index: number;
  executed: Set<string>;
  sleep?: (ms: number) => Promise<void>;
  run?: typeof runAllowed;
  /** Where keys are meant to go: set by the last click or open, read before typing or pressing keys. Shared by a task. */
  aim?: { current: Aim | null };
  /** Jarvis's own commands (activity dashboard, settings, mode), done by the menu bar app. */
  jarvis?: (what: "activity" | "settings" | "mode", mode?: "drive" | "dry" | "guide") => Promise<string>;
  /** Work through the applications, and ask each time a step needs the person's own mouse and keyboard. */
  background?: Background;
  /** MCP servers the person connected. */
  mcp?: McpHub;
  /** Called when a borrowed screen is really in use, and when it is given back. */
  onScreen?: (inUse: boolean) => void;
  stopped?: () => boolean;
};

/** What a step aimed at: the application, its process (a different window of another process differs), and the element clicked. */
export type Aim = { app: string; pid: number | null; element: Element | null };

const TEXTISH = /AXTextField|AXSearchField|AXComboBox|AXTextArea|Edit|Document|entry|text/i;

/**
 * Keys go only where they are aimed. Before typing or a key press: the application in front, its process, and the
 * element with the keyboard must match what the step named (`in "App"`), what was just clicked or opened, or else what
 * was in front when the screen was looked at. Null when they match; otherwise what is wrong, in plain words.
 * Jarvis never reads a window's title, so "the window" is told by its application and process.
 */
export function aimMismatch(c: Command, aim: Aim | null, seen: Front | null, now: Front | null, focused: Focused | null): string | null {
  if (c.op !== "type" && c.op !== "press") return null;
  const expected = c.app ?? aim?.app ?? seen?.app ?? null;
  const what = c.op === "type" ? "the text" : `${c.combo}`;
  if (!now?.app) return `Jarvis cannot tell which application is in front, so ${what} could go anywhere.`;
  if (/^jarvis$/i.test(now.app) && !(expected && /^jarvis$/i.test(expected))) return `Jarvis's own window has the keyboard, not ${expected ?? "the app you meant"}.`;
  if (expected && !sameApp(expected, now.app)) return `${now.app} is in front, not ${expected}, so ${what} would go to ${now.app}.`;
  const pid = aim && sameApp(aim.app, now.app) ? aim.pid : seen && sameApp(seen.app, now.app) ? seen.pid ?? null : null;
  if (pid && now.pid && pid !== now.pid) return `A different ${now.app} is in front than the one Jarvis was working in.`;
  if (focused?.app && !sameApp(now.app, focused.app) && !/^jarvis$/i.test(focused.app)) return `The keyboard is in ${focused.app}, not ${now.app}.`;
  if (c.op === "type") {
    if (!focused || !focused.role) return `Nothing in ${now.app} has the keyboard, so the text would go nowhere.`;
    if (aim?.element && TEXTISH.test(aim.element.role) && !TEXTISH.test(focused.role)) return `The field Jarvis clicked${aim.element.label ? ` ("${aim.element.label}")` : ""} does not have the keyboard.`;
  }
  return null;
}

export type Outcome = "done" | "failed" | "refused" | "declined" | "planned" | "skipped" | "noop";
export type ActResult = { outcome: Outcome; verdict: Verdict; text: string; output?: string; /** For the person, on screen only. */ what?: string };

export const actionKey = (task: string, step: number, index: number, op: string) => createHash("sha256").update(`${task}:${step}:${index}:${op}`).digest("hex").slice(0, 32);

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Where a target is, in screen points, and the element there when it can be read. */
export async function resolve(target: Target, obs: Observation | null, platform: Platform): Promise<{ x: number; y: number; element: Element | null; unknown: boolean } | { error: string }> {
  if (target.kind === "element") {
    const el = obs?.elements?.find((e) => e.id === target.id);
    if (!el) return { error: `There is no element #${target.id} on the screen now.` };
    return { ...center(el), element: el, unknown: false };
  }
  const scale = obs?.scale ?? 1;
  if (obs?.target) {
    // The picture is one window's, which may be behind others: what is under that point on the screen can be another
    // application's. The element comes from the window's own list, or it is unknown (and so it asks).
    const f = obs.target.frame;
    if (!f) return { error: `${obs.target.app} has no window open.` };
    const x = target.x / scale + f.x, y = target.y / scale + f.y;
    if (target.x / scale > f.w || target.y / scale > f.h) return { error: `${Math.round(target.x)},${Math.round(target.y)} is outside the window.` };
    const over = (obs.elements ?? []).filter((e) => x >= e.x && x <= e.x + e.w && y >= e.y && y <= e.y + e.h).sort((a, b) => a.w * a.h - b.w * b.h)[0] ?? null;
    return { x, y, element: over, unknown: over === null };
  }
  const x = target.x / scale, y = target.y / scale;
  if (obs?.screen && (x > obs.screen.w || y > obs.screen.h)) return { error: `${Math.round(target.x)},${Math.round(target.y)} is outside the screen.` };
  const element = await platform.elementAt(x, y);
  return { x, y, element, unknown: element === null };
}

function confirmFor(c: Command, v: Verdict, app: string | null, element: Element | null): ConfirmRequest {
  const where = app ? ` in ${app}` : "";
  let action = describe(c);
  let details: string | undefined;
  if (c.op === "tap") action = element?.label ? `Press "${element.label}"${where}` : `Press an unnamed ${roleName(element?.role)}${where}`;
  else if (c.op === "fill") { action = `${c.how === "replace" ? "Fill in" : "Add to"} ${element?.label ? `"${element.label}"` : "a field"}${where}`; if (!element?.secure) details = c.text.slice(0, 4000); }
  else if (c.op === "menu") action = `Choose ${c.path.join(" \u203a ")}${where}`;
  else if (c.op === "app") { const a = APP_ACTIONS.get(c.action); if (a) { action = a.says(c.args); details = a.details?.(c.args); } }
  else if (c.op === "shortcut") { action = `Run your Shortcut "${c.name}"`; details = c.input; }
  else if (c.op === "mcp") { action = `Use "${c.tool}" from ${c.server}`; details = JSON.stringify(c.args, null, 2).slice(0, 4000); }
  else if (c.op === "start") action = `Open ${c.app} in the background`;
  else if (c.op === "click" && !element?.label) action = `${c.count === 2 ? "Double-click" : c.button === "right" ? "Right-click" : "Click"} ${element ? `an unnamed ${roleName(element.role)}` : "a spot"}${where}`;
  else if (c.op === "click" && element?.label) action = `Click "${element.label}"${where}`;
  else if (c.op === "type") action = `Type ${c.text.length} characters${where}`;
  else if (c.op === "press") action = `Press ${c.combo}${where}`;
  else if (c.op === "open") action = c.homepage ? describe(c) : `Open ${c.app}`;
  else if (c.op === "run") action = `Run the allowed command "${c.name}"${c.args.length ? ` with ${c.args.join(" ")}` : ""}`;
  else action = `${action}${where}`;
  const title = v.kinds.includes("logout") ? "Log out or lock the Mac?" : v.kinds.includes("quit") ? "Quit an app?" : v.kinds.includes("close") ? "Close this window?" : v.kinds.includes("shortcut") ? "Use this shortcut?" : v.kinds.includes("password") ? "Type into a password field?" : v.kinds.includes("pay") ? "Make a payment?" : v.kinds.includes("delete") ? "Delete something?" : v.kinds.includes("send") ? "Send this?" : v.kinds.includes("post") ? "Post this?" : v.kinds.includes("approve") ? "Approve this?" : v.kinds.includes("submit") ? "Submit this?" : v.kinds.includes("run_shortcut") ? "Run this Shortcut?" : v.kinds.includes("mcp") ? "Use this tool?" : v.kinds.includes("screen") ? "I need your screen for a few seconds" : "Allow this action?";
  const screen = v.kinds.includes("screen");
  if (c.op === "type" && screen) details = c.text.slice(0, 4000);
  return {
    title, action, body: "Jarvis wants to do this for you.", reason: v.reason, ...(details ? { details } : {}),
    // Only the screen is asked for, nothing consequential: an exact spoken "confirm" is enough.
    ...(screen ? { idleOffered: true, allowLabel: "Use it now", ...(v.kinds.length === 1 ? { voiceEligible: true } : {}) } : {}),
  };
}

const roleName = (role?: string) => (role ?? "").split("/")[0]!.replace(/^AX/, "").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase() || "control";

/** What a step does, for the person watching: with the button's name and the message's subject. Never written to a log. */
export function tellPerson(c: Command, app: string | null, element: Element | null): string {
  const v: Verdict = { decision: "allow", kinds: [], reason: "" };
  return confirmFor(c, v, app, element).action;
}

/** Jarvis waits for this many seconds without the person's hands on the computer before it borrows the screen. */
export const IDLE_SECONDS = 5;

async function waitForIdle(ctx: ActContext, sleep: (ms: number) => Promise<void>): Promise<boolean> {
  const until = Date.now() + 30 * 60_000;
  while (Date.now() < until) {
    if (ctx.stopped?.()) return false;
    if ((await ctx.platform.idleSeconds()) >= IDLE_SECONDS) return true;
    await sleep(1000);
  }
  return false;
}

/** Wait up to about three seconds for an application to be in front. */
export async function waitForFront(platform: Platform, app: string, sleep: (ms: number) => Promise<void>): Promise<{ ok: boolean; app: string | null }> {
  let last: string | null = null;
  for (let i = 0; i < 12; i++) {
    last = (await platform.foreground())?.app ?? null;
    if (sameApp(app, last)) return { ok: true, app: last };
    await sleep(250);
  }
  return { ok: false, app: last };
}

export async function act(c: Command, ctx: ActContext): Promise<ActResult> {
  const el = c.op === "tap" || c.op === "fill" ? ctx.obs?.elements?.find((e) => e.id === c.id) ?? null : c.op === "click" && c.target.kind === "element" ? ctx.obs?.elements?.find((e) => e.id === (c.target as { id: number }).id) ?? null : null;
  const app = c.op === "menu" ? c.app ?? ctx.obs?.target?.app ?? null : c.op === "type" || c.op === "press" ? c.app ?? ctx.obs?.target?.app ?? ctx.obs?.front?.app ?? null : ctx.obs?.target?.app ?? el?.app ?? ctx.obs?.front?.app ?? null;
  return { ...(await perform(c, ctx)), what: tellPerson(c, app, el) };
}

async function perform(c: Command, ctx: ActContext): Promise<ActResult> {
  const sleep = ctx.sleep ?? realSleep;
  const now = () => new Date().toISOString();
  const key = actionKey(ctx.task, ctx.step, ctx.index, c.op);
  const front = ctx.obs?.front ?? (await ctx.platform.foreground());
  const focused = ctx.obs?.focused ?? (await ctx.platform.focused());
  const secureInput = ctx.obs ? ctx.obs.secureInput : await ctx.platform.secureInput();

  let where: { x: number; y: number; element: Element | null; unknown: boolean } | null = null;
  if (c.op === "click" || c.op === "point") {
    const r = await resolve(c.target, ctx.obs, ctx.platform);
    if ("error" in r) {
      const v: Verdict = { decision: "deny", kinds: [], reason: r.error };
      ctx.store.action({ key, task: ctx.task, step: ctx.step, phase: "decided", at: now(), command: describe(c), decision: "deny", reason: r.error });
      return { outcome: "refused", verdict: v, text: r.error };
    }
    where = r;
  }
  // A background step names an element or a window of the last look; one that is not there is refused, not guessed.
  const bg = ctx.background;
  const goal = ctx.obs?.target ?? null;
  const refuse = (why: string): ActResult => {
    ctx.store.action({ key, task: ctx.task, step: ctx.step, phase: "decided", at: now(), command: describe(c), decision: "deny", reason: why });
    return { outcome: "refused", verdict: { decision: "deny", kinds: [], reason: why }, text: why };
  };
  let touched: Element | null = null;
  if (c.op === "tap" || c.op === "fill" || c.op === "menu" || c.op === "start" || c.op === "app" || c.op === "shortcut") {
    if (!bg) return refuse("Working in the background is not available here.");
    if (c.op === "menu" && !bg.menu) return refuse("Choosing menu items in the background is not available on this computer.");
    if (c.op === "shortcut" && !bg.runShortcut) return refuse("Shortcuts are only available on a Mac.");
  }
  if (c.op === "tap" || c.op === "fill") {
    touched = ctx.obs?.elements?.find((e) => e.id === c.id) ?? null;
    if (!goal?.window && !goal?.frame) return refuse("There is no window to work in. Look at an application first.");
    if (!touched) return refuse(`There is no element #${c.id} in ${goal.app} now.`);
    if (!touched.path) return refuse(`Element #${c.id} cannot be used in the background.`);
  }
  const needsScreen = !!bg && NEEDS_SCREEN.has(c.op);
  if (needsScreen && !goal) return refuse("Look at an application first, so it is clear where this goes.");
  const keysFor = needsScreen ? (c.op === "type" || c.op === "press" ? c.app : undefined) ?? goal!.app : null;
  if (c.op === "mcp" && !ctx.mcp?.has(c.server, c.tool)) return refuse(`No connected MCP server called "${c.server}" has a tool called "${c.tool}".`);
  // Keys meant for a window behind others are judged by what has the keyboard in that window, not where the person types.
  const inWindow = keysFor ? ctx.obs?.elements?.find((e) => e.focused) ?? null : null;
  const holds: Focused | null = keysFor ? (inWindow ? { role: inWindow.role, label: inWindow.label, secure: inWindow.secure === true, app: keysFor } : null) : focused;
  // Closing a window: whether it has unsaved changes decides whether it asks (unknown asks).
  const edited = c.op === "press" && /^cmd\+w$/.test(c.combo.toLowerCase().replace(/\s/g, "")) ? keysFor ? null : (await ctx.platform.frontEdited?.()) ?? null : undefined;
  const verdict = decide({
    command: c, mode: ctx.mode, front: keysFor ? { app: keysFor, privateWindow: null } : front, focused: holds, secureInput, policy: ctx.policy, edited,
    target: keysFor ?? goal?.app ?? null, needsScreen, mcpAllowed: c.op === "mcp" && !!ctx.mcp?.allowed(c.server, c.tool),
    element: touched ?? where?.element ?? (c.op === "type" && holds ? { id: 0, role: holds.role, label: holds.label, x: 0, y: 0, w: 0, h: 0, secure: holds.secure } : null),
    elementUnknown: where?.unknown,
  });
  ctx.store.action({ key, task: ctx.task, step: ctx.step, phase: "decided", at: now(), command: describe(c), decision: verdict.decision, reason: ctx.mode === "dry" ? `Dry run. ${verdict.reason}` : verdict.reason });

  if (verdict.decision === "deny") return { outcome: "refused", verdict, text: verdict.reason };

  // Things that change nothing.
  if (c.op === "point") {
    if (ctx.mode !== "dry") await ctx.platform.point(where!.x, where!.y, c.text);
    return { outcome: "noop", verdict, text: `Pointed at ${Math.round(where!.x)},${Math.round(where!.y)}: ${c.text}` };
  }
  if (c.op === "wait") {
    if (ctx.mode !== "dry") await (ctx.sleep ?? realSleep)(c.seconds * 1000);
    return { outcome: "noop", verdict, text: `Waited ${c.seconds}s.` };
  }
  if (c.op === "look") return { outcome: "noop", verdict, text: `Looking at ${c.app}.` };
  if (c.op === "say" || c.op === "note" || c.op === "ask" || c.op === "done") return { outcome: "noop", verdict, text: c.text };
  if (c.op === "jarvis" && c.what === "mode" && c.mode === "drive") {
    // Acting on the screen is the person's choice: the model can move to Dry run or Guide, never to Drive.
    const why = "Only you can switch Jarvis to Drive: use Switch to Drive in the panel or the menu.";
    ctx.store.action({ key, task: ctx.task, step: ctx.step, phase: "settled", at: now(), command: describe(c), outcome: "refused", reason: why });
    return { outcome: "refused", verdict: { decision: "deny", kinds: [], reason: why }, text: why };
  }
  if (c.op === "jarvis") {
    // Jarvis's own windows and settings: nothing on the person's screen is clicked or typed. Planned only in a dry run.
    if (ctx.mode === "dry") return { outcome: "planned", verdict, text: "Would run." };
    if (!ctx.jarvis) return { outcome: "failed", verdict, text: "Jarvis's own commands work in the menu bar app." };
    const said = await ctx.jarvis(c.what, c.mode);
    ctx.store.action({ key, task: ctx.task, step: ctx.step, phase: "settled", at: now(), command: describe(c), outcome: "done" });
    return { outcome: "done", verdict, text: said };
  }

  if (ctx.mode === "dry") {
    ctx.store.action({ key, task: ctx.task, step: ctx.step, phase: "settled", at: now(), command: describe(c), outcome: "planned" });
    return { outcome: "planned", verdict, text: verdict.decision === "ask" ? `Would ask you first: ${verdict.reason}` : "Would run." };
  }
  if (ctx.executed.has(key)) {
    ctx.store.action({ key, task: ctx.task, step: ctx.step, phase: "settled", at: now(), command: describe(c), outcome: "skipped", reason: "already executed under this key" });
    return { outcome: "skipped", verdict, text: "Already done; not done twice." };
  }
  let whenIdle = false;
  if (verdict.decision === "ask") {
    // Name the app the action lands in (the element's own app), not whatever happens to be in front.
    const answer = await ctx.ask(confirmFor(c, verdict, (c.op === "menu" ? c.app : null) ?? keysFor ?? where?.element?.app ?? goal?.app ?? front?.app ?? null, touched ?? where?.element ?? null));
    const allowed = answer !== false;
    whenIdle = answer === "idle";
    ctx.store.turn("confirm", allowed ? `Allowed: ${describe(c)}` : `Declined: ${describe(c)}`, { task: ctx.task, allowed, kinds: verdict.kinds }, "person");
    if (!allowed) {
      ctx.store.action({ key, task: ctx.task, step: ctx.step, phase: "settled", at: now(), command: describe(c), outcome: "refused", reason: "the person did not allow it" });
      return { outcome: "declined", verdict, text: "You did not allow it." };
    }
  }

  if (needsScreen) return borrowScreen(c, ctx, { key, verdict, whenIdle, where, app: keysFor!, sleep, now });

  // Keys go only where they are aimed: look again just before, and ask when it is not the same place.
  if (c.op === "type" || c.op === "press") {
    const nowFront = await ctx.platform.foreground();
    const nowFocus = await ctx.platform.focused();
    const wrong = aimMismatch(c, ctx.aim?.current ?? null, ctx.obs?.front ?? front, nowFront, nowFocus);
    if (wrong) {
      ctx.store.action({ key, task: ctx.task, step: ctx.step, phase: "decided", at: now(), command: describe(c), decision: "ask", reason: `Not where it was aimed: ${wrong}` });
      const voiceEligible = c.op === "type" && verdict.decision === "allow" && !nowFocus?.role &&
        !secureInput && !nowFocus?.secure && !!nowFront && !nowFront.privateWindow &&
        /^(Safari|Google Chrome|Microsoft Edge|Firefox|Brave Browser|Arc)$/i.test(nowFront.app) &&
        wrong.startsWith("Nothing in ") && (ctx.requestedText?.toLowerCase() === c.text.toLowerCase() || /^(?:https:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,63}\/?$/i.test(c.text));
      const go = await ctx.ask({ voiceEligible, title: c.op === "type" ? "Type here?" : "Press keys here?", action: voiceEligible && c.op === "type" ? `Enter ${c.text} in ${nowFront!.app}` : `${describe(c)}${nowFront?.app ? ` in ${nowFront.app}` : ""}`, body: "Jarvis stopped before typing.", reason: wrong, allowLabel: "Go ahead", denyLabel: "Stop", kind: "confirm" });
      ctx.store.turn("confirm", go ? `Allowed despite: ${wrong}` : `Stopped: ${wrong}`, { task: ctx.task, allowed: go, kinds: ["aim"] }, "person");
      if (go && voiceEligible) {
        const active = await ctx.platform.foreground();
        const target = await ctx.platform.focused();
        if (!active || active.app !== nowFront?.app || active.pid !== nowFront.pid || active.domain !== nowFront.domain || active.privateWindow ||
            target?.secure || target?.role !== nowFocus?.role || await ctx.platform.secureInput()) {
          return { outcome: "refused", verdict, text: "Browser focus changed. Check the address bar and try again." };
        }
      }
      if (!go) {
        ctx.store.action({ key, task: ctx.task, step: ctx.step, phase: "settled", at: now(), command: describe(c), outcome: "refused", reason: wrong });
        return { outcome: "declined", verdict, text: `Stopped: ${wrong}` };
      }
    }
  }

  ctx.store.action({ key, task: ctx.task, step: ctx.step, phase: "executed", at: now(), command: describe(c) });
  ctx.executed.add(key);
  try {
    let output: string | undefined;
    switch (c.op) {
      case "click": await ctx.platform.click(where!.x, where!.y, { button: c.button, count: c.count }); break;
      case "type": await ctx.platform.type(c.text); break;
      case "press": await ctx.platform.key(c.combo); break;
      case "scroll": {
        const d = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }[c.direction];
        await ctx.platform.scroll(d[0]! * c.amount, d[1]! * c.amount);
        break;
      }
      case "open": {
        if (c.homepage) {
          const current = await ctx.platform.foreground();
          if (!ctx.platform.openHomepage || current?.app !== c.app || current.privateWindow ||
              current.pid !== front?.pid || current.bundleId !== front?.bundleId) throw new Error("Browser changed. Please ask again.");
          await ctx.platform.openHomepage(c.app, c.homepage);
          break;
        }
        await ctx.platform.openApp(c.app);
        // Done only when the application is actually in front.
        const activated = await waitForFront(ctx.platform, c.app, ctx.sleep ?? realSleep);
        if (!activated.ok) throw new Error(`${c.app} did not come to the front${activated.app ? ` (${activated.app} is in front)` : ""}.`);
        break;
      }
      case "start": await bg!.start(c.app); break;
      case "tap": await bg!.press(goal!, touched!); break;
      case "fill": await bg!.setText(goal!, touched!, c.text, c.how); break;
      case "menu": {
        const t = c.app && !(goal && sameApp(c.app, goal.app)) ? await bg!.target(c.app) : goal;
        if (!t) throw new Error(`${c.app ?? "That application"} is not open. Start it first.`);
        await bg!.menu!(t, c.path);
        break;
      }
      case "app": output = await runAction(APP_ACTIONS.get(c.action)!, c.args, bg!); break;
      case "shortcut": output = await bg!.runShortcut!(c.name, c.input); break;
      case "mcp": output = await ctx.mcp!.call(c.server, c.tool, c.args); break;
      case "run": {
        const cmd = findCommand(c.name, ctx.policy)!;
        const r = await (ctx.run ?? runAllowed)(cmd, c.args);
        output = r.output;
        if (!r.ok) throw new Error(r.output || `"${c.name}" did not succeed.`);
        break;
      }
    }
    // Remember where the next keys are meant to go.
    if (ctx.aim && (c.op === "click" || c.op === "open")) {
      const f = await ctx.platform.foreground();
      ctx.aim.current = c.op === "open" ? { app: f?.app ?? c.app, pid: f?.pid ?? null, element: null } : { app: where?.element?.app ?? f?.app ?? "", pid: f?.pid ?? null, element: where?.element ?? null };
    }
    ctx.store.action({ key, task: ctx.task, step: ctx.step, phase: "settled", at: now(), command: describe(c), outcome: "done" });
    return { outcome: "done", verdict, text: `Done: ${describe(c)}.`, output };
  } catch (e) {
    // A step that failed part way lets go of anything it pressed before anything else happens.
    if (c.op === "click" || c.op === "type" || c.op === "press" || c.op === "scroll") await releaseQuietly(ctx.platform, `${c.op} failed`);
    const msg = (e as Error).message.slice(0, 300);
    ctx.store.action({ key, task: ctx.task, step: ctx.step, phase: "settled", at: now(), command: describe(c), outcome: "failed", error: msg });
    return { outcome: "failed", verdict, text: msg };
  }
}

/**
 * A step that needs the real mouse or keyboard, after the person lent the screen: wait until their hands are off if they
 * asked for that, bring the application forward, check it is still the same place, do the one step, and give the screen
 * back to the application they were using.
 */
async function borrowScreen(c: Command, ctx: ActContext, o: { key: string; verdict: Verdict; whenIdle: boolean; where: { x: number; y: number; element: Element | null } | null; app: string; sleep: (ms: number) => Promise<void>; now: () => string }): Promise<ActResult> {
  const bg = ctx.background!, { verdict } = o;
  const settle = (outcome: "done" | "failed" | "refused", why?: string) => ctx.store.action({ key: o.key, task: ctx.task, step: ctx.step, phase: "settled", at: o.now(), command: describe(c), outcome, ...(why ? { reason: why } : {}) });
  if (o.whenIdle && !(await waitForIdle(ctx, o.sleep))) { settle("refused", "stopped while waiting for the screen"); return { outcome: "declined", verdict, text: "Stopped while waiting for your screen." }; }
  const before = await ctx.platform.foreground();
  ctx.onScreen?.(true);
  let done = false;
  try {
    const t = await bg.target(o.app);
    if (!t) throw new Error(`${o.app} is not open any more.`);
    if (!sameApp(o.app, before?.app)) await bg.raise({ app: t.app, pid: t.pid });
    const front = await waitForFront(ctx.platform, o.app, o.sleep);
    if (!front.ok) throw new Error(`${o.app} did not come to the front${front.app ? ` (${front.app} is in front)` : ""}, so nothing was done.`);
    if (ctx.stopped?.()) throw new Error("Stopped before anything was done.");
    if (c.op === "click") {
      // The window can have moved or changed since the look: what is there now must be what the person was asked about.
      const moved = t.frame && ctx.obs?.target?.frame ? { x: t.frame.x - ctx.obs.target.frame.x, y: t.frame.y - ctx.obs.target.frame.y } : { x: 0, y: 0 };
      const x = o.where!.x + moved.x, y = o.where!.y + moved.y;
      const there = await ctx.platform.elementAt(x, y);
      if (there?.app && !sameApp(o.app, there.app)) throw new Error(`${there.app} is over that spot now, so nothing was clicked.`);
      const words = `${there?.label ?? ""} ${there?.value ?? ""}`;
      const fresh = [...wordKinds(words, ctx.policy.waitWords).kinds, ...leaveKinds(words)].filter((k) => k !== "click" && !verdict.kinds.includes(k));
      if (fresh.length) throw new Error(`What is there now ("${there!.label}") is not what you were asked about, so nothing was clicked.`);
      o.where = { x, y, element: there };
    } else if (c.op === "type" || c.op === "press") {
      const at = await ctx.platform.focused();
      const wrong = aimMismatch(c.app ? c : { ...c, app: o.app }, null, null, await ctx.platform.foreground(), at);
      if (wrong) throw new Error(`${wrong} Nothing was typed.`);
      if ((at?.secure || (await ctx.platform.secureInput())) && !verdict.kinds.includes("password")) throw new Error("A password field has the keyboard now. Nothing was typed.");
      if (c.op === "press") {
        // Return in a text area is a new line; in the field that has the keyboard by now it may send.
        const k = keyCheck(c.combo, { focused: at, app: o.app, edited: null });
        if (k.kinds.some((x) => !verdict.kinds.includes(x))) throw new Error(`The keyboard is somewhere else now, where ${c.combo} could do more than you were asked about. Nothing was pressed.`);
      }
    }
    ctx.store.action({ key: o.key, task: ctx.task, step: ctx.step, phase: "executed", at: o.now(), command: describe(c) });
    ctx.executed.add(o.key);
    done = true;
    if (c.op === "click") await ctx.platform.click(o.where!.x, o.where!.y, { button: c.button, count: c.count });
    else if (c.op === "type") await ctx.platform.type(c.text);
    else if (c.op === "press") await ctx.platform.key(c.combo);
    else if (c.op === "scroll") { const d = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }[c.direction]; await ctx.platform.scroll(d[0]! * c.amount, d[1]! * c.amount); }
    settle("done");
    return { outcome: "done", verdict, text: `Done: ${describe(c)}.` };
  } catch (e) {
    if (done) await releaseQuietly(ctx.platform, `${c.op} failed`);
    const msg = (e as Error).message.slice(0, 300);
    settle("failed", msg);
    return { outcome: "failed", verdict, text: msg };
  } finally {
    ctx.onScreen?.(false);
    if (before?.app && !sameApp(o.app, before.app)) { await o.sleep(200); await bg.raise({ app: before.app, pid: before.pid ?? null }).catch(() => {}); }
  }
}
