/**
 * The command language. A model answers with one command per line; anything else on a line is ignored and said so.
 *
 *   click X Y [right|double]       click #N [right|double]     (#N is an element from the list Jarvis sent)
 *   type "text" [in "App"]         text as a JSON string; "in" names the app it is meant for
 *   press cmd+s [in "App"]         a key or a combination; "in" names the app it is meant for
 *   scroll down [N]                up, down, left or right, N lines (default 5)
 *   open "TextEdit"                open an application
 *   run NAME [args...]             a command from the allow list, by name. Never a shell.
 *   wait 1.5                       seconds, at most 10
 *   point X Y "text"               point #N "text"   (Guide mode: show where, never act)
 *   say "text"                     tell the person something
 *   ask "question"                 stop and ask the person
 *   done "summary"                 the task is finished
 *   jarvis activity                Jarvis's own: show the person's activity dashboard
 *   jarvis settings                Jarvis's own: open Jarvis's settings
 *   jarvis mode drive|dry|guide    Jarvis's own: switch the mode for the next requests
 *
 * In the background (no mouse, no keyboard, nothing comes to the front):
 *   look "Mail"                    look at that application's window from now on, even behind other windows
 *   start "Notes"                  open an application without bringing it to the front
 *   tap #N                         press a button, link, checkbox or tab through accessibility
 *   fill #N "text"                 put text in a field, replacing what is there; append #N "text" adds to the end
 *   menu "File > New Note" in "Notes"
 *   app mail.draft {"to":"..."}    one of the app actions in src/apps/catalog.ts, with JSON arguments
 *   shortcut "Name" ["input"]      run one of the person's Shortcuts; always asks
 *   mcp SERVER TOOL {...}          a tool of an MCP server the person connected
 *   note "text"                    shown in the activity panel, never spoken
 *
 * Coordinates are in the picture's pixels. Jarvis turns them into screen points.
 */
export type Target = { kind: "xy"; x: number; y: number } | { kind: "element"; id: number };

export type Command =
  | { op: "click"; target: Target; button: "left" | "right"; count: number }
  | { op: "type"; text: string; app?: string }
  | { op: "press"; combo: string; app?: string }
  | { op: "scroll"; direction: "up" | "down" | "left" | "right"; amount: number }
  | { op: "open"; app: string; homepage?: string }
  | { op: "run"; name: string; args: string[] }
  | { op: "wait"; seconds: number }
  | { op: "point"; target: Target; text: string }
  | { op: "say"; text: string }
  | { op: "ask"; text: string }
  | { op: "done"; text: string }
  | { op: "look"; app: string }
  | { op: "start"; app: string }
  | { op: "tap"; id: number }
  | { op: "fill"; id: number; text: string; how: "replace" | "append" | "insert" }
  | { op: "menu"; path: string[]; app?: string }
  | { op: "app"; action: string; args: Record<string, unknown> }
  | { op: "shortcut"; name: string; input?: string }
  | { op: "mcp"; server: string; tool: string; args: Record<string, unknown> }
  | { op: "note"; text: string }
  | { op: "jarvis"; what: "activity" | "settings" | "mode"; mode?: "drive" | "dry" | "guide" };

export type Parsed = { commands: Command[]; ignored: { line: string; why: string }[] };

/** Words, with "double quoted" JSON strings kept whole. */
export function tokens(line: string): string[] | null {
  const out: string[] = [];
  let i = 0;
  while (i < line.length) {
    if (/\s/.test(line[i]!)) { i++; continue; }
    if (line[i] === '"') {
      let j = i + 1;
      while (j < line.length && line[j] !== '"') j += line[j] === "\\" ? 2 : 1;
      if (j >= line.length) return null;
      try { out.push(JSON.parse(line.slice(i, j + 1))); } catch { return null; }
      i = j + 1;
    } else {
      let j = i;
      while (j < line.length && !/\s/.test(line[j]!)) j++;
      out.push(line.slice(i, j));
      i = j;
    }
  }
  return out;
}

function target(t: string[]): { target: Target; rest: string[] } | null {
  if (t[0]?.startsWith("#")) {
    const id = Number(t[0].slice(1));
    return Number.isInteger(id) && id > 0 ? { target: { kind: "element", id }, rest: t.slice(1) } : null;
  }
  const x = Number(t[0]), y = Number(t[1]);
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0) return null;
  return { target: { kind: "xy", x, y }, rest: t.slice(2) };
}

/** A trailing `in "App"`: the application the keys are meant for. */
function aimedAt(args: string[]): { rest: string[]; app: string | null } {
  if (args.length >= 3 && args[args.length - 2]!.toLowerCase() === "in" && args.at(-1)!.trim()) return { rest: args.slice(0, -2), app: args.at(-1)!.trim() };
  return { rest: args, app: null };
}

/** The JSON object at the end of an `app` or `mcp` line; {} when there is none, null when it is not one. */
function jsonArgs(tail: string): Record<string, unknown> | null {
  if (!tail.trim()) return {};
  try { const v = JSON.parse(tail); return v && typeof v === "object" && !Array.isArray(v) ? v : null; } catch { return null; }
}

export function parseLine(raw: string): Command | { why: string } {
  const line = raw.trim().replace(/^[-*>\d.)\s]+(?=[a-z])/i, "").replace(/^`+|`+$/g, "");
  // These carry JSON, which the word splitter below would take apart.
  let m = /^app\s+([a-z]+\.[a-z-]+)\s*(.*)$/is.exec(line);
  if (m) {
    const a = jsonArgs(m[2]!);
    return a ? { op: "app", action: m[1]!.toLowerCase(), args: a } : { why: "app needs its arguments as one JSON object on the same line" };
  }
  m = /^mcp\s+([\w.-]+)\s+([\w./-]+)\s*(.*)$/s.exec(line);
  if (m) {
    const a = jsonArgs(m[3]!);
    return a ? { op: "mcp", server: m[1]!, tool: m[2]!, args: a } : { why: "mcp needs its arguments as one JSON object on the same line" };
  }
  const t = tokens(line);
  if (!t || !t.length) return { why: "it could not be read" };
  const op = t[0]!.toLowerCase();
  const args = t.slice(1);
  const text = () => args.join(" ").trim();
  switch (op) {
    case "click": {
      const tg = target(args);
      if (!tg) return { why: "click needs X Y or #N" };
      const mod = tg.rest[0]?.toLowerCase();
      return { op: "click", target: tg.target, button: mod === "right" ? "right" : "left", count: mod === "double" ? 2 : 1 };
    }
    case "type": {
      const { rest, app } = aimedAt(args);
      if (!rest.length) return { why: "type needs text" };
      return { op: "type", text: rest.length === 1 ? rest[0]! : rest.join(" ").trim(), ...(app ? { app } : {}) };
    }
    case "press":
    case "key": {
      const { rest, app } = aimedAt(args);
      if (rest.length !== 1 || !/^[a-z0-9+\-=[\];',./\\`]+$/i.test(rest[0]!)) return { why: "press needs one key or combination, like cmd+s" };
      return { op: "press", combo: rest[0]!.toLowerCase(), ...(app ? { app } : {}) };
    }
    case "scroll": {
      const d = args[0]?.toLowerCase();
      if (d !== "up" && d !== "down" && d !== "left" && d !== "right") return { why: "scroll needs up, down, left or right" };
      const n = args[1] === undefined ? 5 : Number(args[1]);
      if (!Number.isFinite(n) || n <= 0) return { why: "scroll amount must be a positive number" };
      return { op: "scroll", direction: d, amount: Math.min(Math.round(n), 50) };
    }
    case "open":
      if (!args.length) return { why: "open needs an application name" };
      return { op: "open", app: text() };
    case "run":
      if (!args[0] || !/^[a-z0-9][a-z0-9-]*$/.test(args[0])) return { why: "run needs a command name from the allow list" };
      return { op: "run", name: args[0], args: args.slice(1) };
    case "wait": {
      const s = Number(args[0] ?? 1);
      if (!Number.isFinite(s) || s < 0) return { why: "wait needs seconds" };
      return { op: "wait", seconds: Math.min(s, 10) };
    }
    case "point": {
      const tg = target(args);
      if (!tg) return { why: "point needs X Y or #N, then the explanation" };
      return { op: "point", target: tg.target, text: tg.rest.join(" ").trim() };
    }
    case "look":
      if (!args.length) return { why: "look needs an application name" };
      return { op: "look", app: text() };
    case "start":
      if (!args.length) return { why: "start needs an application name" };
      return { op: "start", app: text() };
    case "tap": {
      const tg = target(args);
      if (tg?.target.kind !== "element") return { why: "tap needs #N, an element from the list" };
      return { op: "tap", id: tg.target.id };
    }
    case "fill":
    case "append": {
      const tg = target(args);
      if (tg?.target.kind !== "element" || !tg.rest.length) return { why: `${op} needs #N and the text` };
      return { op: "fill", id: tg.target.id, text: tg.rest.join(" "), how: op === "append" ? "append" : "replace" };
    }
    case "menu": {
      const { rest, app } = aimedAt(args);
      const path = rest.join(" ").split(/\s*(?:>|\u203a|\u2192)\s*/).map((x) => x.trim()).filter(Boolean);
      if (path.length < 2) return { why: 'menu needs the menu and the item, like "File > New"' };
      return { op: "menu", path, ...(app ? { app } : {}) };
    }
    case "shortcut":
      if (!args[0]?.trim()) return { why: "shortcut needs the Shortcut's name in quotes" };
      return { op: "shortcut", name: args[0]!.trim(), ...(args.length > 1 ? { input: args.slice(1).join(" ") } : {}) };
    case "note": return { op: "note", text: text() };
    case "app": return { why: 'app needs an action and JSON arguments, like app mail.recent {"count":5}' };
    case "mcp": return { why: "mcp needs a server, a tool and JSON arguments" };
    case "say": return { op: "say", text: text() };
    case "ask": return { op: "ask", text: text() || "I need your input to continue." };
    case "done": return { op: "done", text: text() };
    case "jarvis": {
      const w = args[0]?.toLowerCase();
      if (w === "activity" || w === "dashboard") return { op: "jarvis", what: "activity" };
      if (w === "settings" || w === "setup") return { op: "jarvis", what: "settings" };
      if (w === "mode" && (args[1] === "drive" || args[1] === "dry" || args[1] === "guide")) return { op: "jarvis", what: "mode", mode: args[1] };
      return { why: "jarvis takes activity, settings, or mode drive|dry|guide" };
    }
    default: return { why: `"${op}" is not a command` };
  }
}

/** Read a model's answer. Blank lines and code fences are skipped; nothing after `done` or `ask` is read. */
export function parse(answer: string): Parsed {
  const commands: Command[] = [];
  const ignored: Parsed["ignored"] = [];
  for (const raw of answer.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("```") || line.startsWith("//")) continue;
    const c = parseLine(line);
    if ("why" in c) { ignored.push({ line: line.slice(0, 200), why: c.why }); continue; }
    commands.push(c);
    if (c.op === "done" || c.op === "ask") break;
  }
  return { commands, ignored };
}

/** One line, the way a person reads it. Typed text is shown only as its length. */
export function describe(c: Command, opts: { showText?: boolean } = {}): string {
  const tg = (t: Target) => (t.kind === "element" ? `#${t.id}` : `${Math.round(t.x)},${Math.round(t.y)}`);
  switch (c.op) {
    case "click": return `${c.count === 2 ? "double-click" : c.button === "right" ? "right-click" : "click"} ${tg(c.target)}`;
    case "type": return (opts.showText ? `type ${JSON.stringify(c.text)}` : `type ${c.text.length} characters`) + (c.app ? ` in ${c.app}` : "");
    case "press": return `press ${c.combo}${c.app ? ` in ${c.app}` : ""}`;
    case "scroll": return `scroll ${c.direction} ${c.amount}`;
    case "open": return c.homepage ? `Open ${c.homepage} in ${c.app}` : `open ${c.app}`;
    case "run": return `run ${c.name}${c.args.length ? ` ${c.args.join(" ")}` : ""}`;
    case "wait": return `wait ${c.seconds}s`;
    case "point": return `point at ${tg(c.target)}: ${c.text}`;
    case "look": return `look at ${c.app}`;
    case "start": return `start ${c.app} in the background`;
    case "tap": return `tap #${c.id}`;
    case "fill": return `${c.how === "replace" ? "fill" : c.how} #${c.id} with ${c.text.length} characters`;
    case "menu": return `choose ${c.path.join(" > ")}${c.app ? ` in ${c.app}` : ""}`;
    // Arguments can hold a message or an address: the log gets the action's name only.
    case "app": return `app ${c.action}`;
    case "shortcut": return `run the shortcut ${c.name}`;
    case "mcp": return `mcp ${c.server} ${c.tool}`;
    // A note says what Jarvis sees: it is for the panel, never for the log.
    case "note": return "note";
    case "say": return `say: ${c.text}`;
    case "ask": return `ask: ${c.text}`;
    case "done": return `done: ${c.text}`;
    case "jarvis": return c.what === "mode" ? `jarvis mode ${c.mode}` : `jarvis ${c.what}`;
  }
}

export const ACTING = new Set<Command["op"]>(["click", "type", "press", "scroll", "open", "run", "start", "tap", "fill", "menu", "app", "shortcut", "mcp"]);
/** The ones that use the person's own mouse or keyboard. Where Jarvis can work in the background, each of these asks first. */
export const NEEDS_SCREEN = new Set<Command["op"]>(["click", "type", "press", "scroll"]);
