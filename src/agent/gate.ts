/**
 * The safety gate. Every command, from the agent loop, the MCP server and a replayed recording, passes here before it
 * runs. It is code, not the model: the model never sees a way around it, and nothing it writes changes a decision.
 *
 * It answers allow, ask (the person decides, in a window of Jarvis's own) or deny, with the reason in plain words.
 *
 *   - Send, delete, pay, submit, post and approve always ask, and so does any typing into a password field.
 *   - So do quit and force quit, log out and lock, closing a window with unsaved changes, Return in Finder (rename or
 *     open), Delete with Command (Move to Trash), and any Command-Shift shortcut not on a short list.
 *   - What else asks is the policy's (`alwaysWait`), up to "any", which makes every action ask.
 *   - Commands run only from the allow list, by name, with arguments checked; never a shell.
 *   - Guide mode never acts. Hidden applications are never acted in. With an app allow list, only those apps.
 *   - A click whose target cannot be read asks, because the gate cannot tell what it would do.
 */
import { ACTING, describe, type Command } from "./commands.ts";
import { appIn, type AllowedCommand, type Policy, type WaitKind } from "../policy.ts";
import { normalizeCombo, type Element, type Focused, type Front } from "../platform/types.ts";

export type Mode = "dry" | "drive" | "guide";
export type Decision = "allow" | "ask" | "deny";
export type Verdict = { decision: Decision; kinds: WaitKind[]; reason: string };

export type GateInput = {
  command: Command;
  mode: Mode;
  front: Front | null;
  focused: Focused | null;
  /** The element the command targets, when it could be read. */
  element: Element | null;
  /** Whether the target was looked for and not found (a click on something unreadable). */
  elementUnknown?: boolean;
  secureInput: boolean;
  policy: Policy;
  /** Whether the front window has unsaved changes (for cmd+w); null when it cannot be told. */
  edited?: boolean | null;
};

/** Words on a button or link that mean the click does one of the consequential things. Whole words only. */
export const WORDS: Record<"send" | "delete" | "pay" | "submit" | "post" | "approve", string[]> = {
  send: ["send", "send now", "reply", "reply all", "forward", "send message", "send email", "send invite", "invite"],
  delete: ["delete", "remove", "trash", "move to trash", "erase", "discard", "empty trash", "destroy", "wipe", "uninstall", "archive", "unsubscribe", "revoke"],
  pay: ["pay", "pay now", "buy", "buy now", "purchase", "checkout", "check out", "place order", "order", "transfer", "send money", "donate", "subscribe", "upgrade", "add payment", "confirm payment"],
  submit: ["submit", "confirm", "save and submit", "file", "apply", "sign", "sign and submit", "finish", "complete"],
  post: ["post", "publish", "tweet", "share", "comment", "go live", "deploy", "release", "merge"],
  approve: ["approve", "accept", "authorize", "authorise", "allow", "grant", "agree", "ok to pay", "release payment"],
};

const PHRASE = (p: string) => new RegExp(`(^|[^a-z])${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+")}([^a-z]|$)`, "i");

export function wordKinds(label: string, extra: readonly string[] = []): { kinds: WaitKind[]; words: string[] } {
  const kinds: WaitKind[] = [];
  const words: string[] = [];
  for (const [kind, list] of Object.entries(WORDS) as [keyof typeof WORDS, string[]][]) {
    const hit = list.find((w) => PHRASE(w).test(label));
    if (hit) { kinds.push(kind); words.push(hit); }
  }
  const custom = extra.find((w) => PHRASE(w).test(label));
  if (custom) { kinds.push("click"); words.push(custom); }
  return { kinds, words };
}

const TEXT_FIELD = /AXTextField|AXSearchField|AXComboBox|Edit|entry|text field/i;
const TEXT_AREA = /AXTextArea|Document|multi/i;

/** Command-Shift shortcuts that only move, find or undo, and so need no yes. Any other Command-Shift combination asks. */
export const CMD_SHIFT_ALLOWED = ["n", "t", "z", "g", "f", "[", "]", "left", "right", "up", "down", "home", "end", "pageup", "pagedown"];

export type KeyContext = { focused: Focused | null; app?: string | null; edited?: boolean | null };

/** What a key press might do, with the reason in plain words. */
export function keyCheck(combo: string, ctx: KeyContext): { kinds: WaitKind[]; why: string } {
  const c = normalizeCombo(combo);
  const parts = c.split("+");
  const has = (m: string) => parts.includes(m);
  const key = parts.filter((p) => !["cmd", "ctrl", "alt", "shift", "fn"].includes(p)).join("+");
  const kinds: WaitKind[] = [];
  let why = "";
  const add = (k: WaitKind, w: string) => { if (!kinds.includes(k)) kinds.push(k); why ||= w; };

  if (/^(cmd|ctrl)\+(enter)$/.test(c) || c === "cmd+shift+d") add("send", `${c} may send.`);
  // Delete or Move to Trash: any Command (or Option) with Delete, and Forward Delete.
  if ((key === "backspace" || key === "delete") && (has("cmd") || has("alt"))) add("delete", `${c} deletes or moves to the Trash.`);
  if (key === "forwarddelete") add("delete", `${c} deletes.`);
  // Log out, lock, quit and force quit.
  if (has("cmd") && key === "q" && (has("shift") || has("ctrl"))) add("logout", `${c} logs out or locks the Mac.`);
  else if (has("cmd") && key === "q") add("quit", `${c} quits ${ctx.app ?? "the app"}.`);
  if (has("cmd") && has("alt") && key === "esc") add("quit", `${c} opens Force Quit.`);
  // Closing: a window with unsaved changes (or when that cannot be told), and closing every window at once.
  if (has("cmd") && key === "w" && !has("shift")) {
    if (has("alt")) add("close", `${c} closes every window of ${ctx.app ?? "the app"}.`);
    else if (ctx.edited !== false) add("close", ctx.edited ? `${c} closes a window with unsaved changes.` : `${c} closes the window, and Jarvis cannot tell whether it has unsaved changes.`);
  }
  // Return or Enter: in Finder it renames or opens what is selected; in a multi-line text area it is a new line;
  // anywhere else it may submit or send.
  if (c === "enter") {
    if (ctx.app && /^finder$/i.test(ctx.app)) add("submit", "In Finder, Return renames or opens what is selected.");
    else {
      const role = ctx.focused?.role ?? "";
      if (!TEXT_AREA.test(role) || TEXT_FIELD.test(role)) add("submit", "enter may submit.");
    }
  }
  // Any other Command-Shift combination not on the short list.
  if (has("cmd") && has("shift") && !kinds.length && !CMD_SHIFT_ALLOWED.includes(key)) add("shortcut", `${c} is a Command-Shift shortcut Jarvis does not know to be harmless.`);
  return { kinds, why };
}

/** What a key press might do. */
export function keyKinds(combo: string, focused: Focused | null, app?: string | null, edited?: boolean | null): WaitKind[] {
  return keyCheck(combo, { focused, app, edited }).kinds;
}

export function findCommand(name: string, policy: Policy): AllowedCommand | null {
  return policy.allowedCommands.find((c) => c.name === name) ?? null;
}

/** Check a run command's extra arguments against its allow list entry. Null when they pass, else the reason. */
export function checkArgs(cmd: AllowedCommand, args: readonly string[]): string | null {
  if (!args.length) return null;
  if (!cmd.extraArgs?.allowed) return `"${cmd.name}" takes no arguments.`;
  if (args.length > (cmd.extraArgs.max ?? 4)) return `"${cmd.name}" takes at most ${cmd.extraArgs.max ?? 4} argument${(cmd.extraArgs.max ?? 4) === 1 ? "" : "s"}.`;
  const re = new RegExp(`^(?:${cmd.extraArgs.pattern})$`);
  const bad = args.find((a) => !re.test(a) || a.startsWith("-"));
  return bad === undefined ? null : `The argument "${bad.slice(0, 40)}" is not allowed for "${cmd.name}".`;
}

function joinKinds(kinds: WaitKind[]): string {
  const words: Record<string, string> = { send: "send", delete: "delete", pay: "pay", submit: "submit", post: "post", approve: "approve", password: "type into a password field", quit: "quit an app", logout: "log out or lock", close: "close a window", shortcut: "use that shortcut", run: "run a command", open_app: "open an application", type: "type", key: "press a key", click: "click", scroll: "scroll", any: "act" };
  const list = [...new Set(kinds.filter((k) => k !== "any"))].map((k) => words[k] ?? k);
  if (!list.length) return "act";
  return list.length === 1 ? list[0]! : `${list.slice(0, -1).join(", ")} or ${list.at(-1)}`;
}

export function decide(input: GateInput): Verdict {
  const { command: c, mode, policy } = input;
  if (!ACTING.has(c.op)) return { decision: "allow", kinds: [], reason: "Nothing on the screen changes." };
  if (mode === "guide") return { decision: "deny", kinds: [], reason: "Guide mode points and explains. It never acts." };

  const front = input.front?.app ?? null;
  // Opening an app is checked against the app it opens; everything else against the app in front.
  const where = c.op === "open" ? c.app : front;
  if (c.op !== "run") {
    if (appIn(where, policy.hiddenApps)) return { decision: "deny", kinds: [], reason: `${where} is hidden from Jarvis by your policy, so Jarvis does not act in it.` };
    if (policy.allowedApps) {
      if (!where) return { decision: "deny", kinds: [], reason: "Jarvis could not tell which application is in front, and your policy allows only some." };
      if (!appIn(where, policy.allowedApps)) return { decision: "deny", kinds: [], reason: `${where} is not on your policy's list of allowed applications (${policy.allowedApps.join(", ")}).` };
    }
  }

  const kinds: WaitKind[] = [];
  let why = "";
  switch (c.op) {
    case "click": {
      kinds.push("click");
      if (input.element) {
        const w = wordKinds(`${input.element.label} ${input.element.value ?? ""}`, policy.waitWords);
        kinds.push(...w.kinds);
        if (w.words.length) why = `The button says "${input.element.label}".`;
      } else if (input.elementUnknown) {
        kinds.push("submit");
        why = "Jarvis cannot read what this click is on, so it cannot rule out a send, delete, payment or submit.";
      }
      break;
    }
    case "type": {
      kinds.push("type");
      if (input.focused?.secure || input.secureInput || input.element?.secure) { kinds.push("password"); why = "The field in focus is a password field."; }
      if (c.text.includes("\n")) { kinds.push("submit"); why ||= "The text ends a line, which may send or submit."; }
      break;
    }
    case "press": {
      kinds.push("key");
      const k = keyCheck(c.combo, { focused: input.focused, app: front, edited: input.edited });
      kinds.push(...k.kinds);
      if (k.kinds.length) why = k.why;
      break;
    }
    case "scroll": kinds.push("scroll"); break;
    case "open": kinds.push("open_app"); if (c.homepage) kinds.push("type"); break;
    case "run": {
      const cmd = findCommand(c.name, policy);
      if (!cmd) return { decision: "deny", kinds: ["run"], reason: `"${c.name}" is not on the allow list of commands. Jarvis never runs anything else.` };
      const bad = checkArgs(cmd, c.args);
      if (bad) return { decision: "deny", kinds: ["run"], reason: bad };
      kinds.push("run");
      break;
    }
  }

  const waiting = kinds.filter((k) => policy.alwaysWait.includes(k));
  if (policy.alwaysWait.includes("any") || waiting.length) {
    const list = policy.alwaysWait.includes("any") && !waiting.length ? ["any" as WaitKind] : waiting;
    return { decision: "ask", kinds: list, reason: `${why ? `${why} ` : ""}Jarvis asks before it may ${joinKinds(list)}.`.trim() };
  }
  return { decision: "allow", kinds, reason: `Allowed: ${describe(c)}.` };
}
