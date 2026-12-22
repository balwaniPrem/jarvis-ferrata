/**
 * Jarvis as an MCP server, over standard input and output, one JSON-RPC message a line. Written by hand: no SDK.
 *
 * Tools: screenshot, screen_elements, click, type, key, scroll, open_app, activity_summary, run_task; and where Jarvis can
 * work in the background, press_element, set_field, choose_menu, start_app, app_action and run_shortcut. Every tool
 * that acts goes through the same gate as the agent loop. The server starts in dry run: tools that act say what they
 * would do and do nothing, unless it was started with --live. Confirmations go to the person in a window of
 * Jarvis's own, never to the model that called the tool. Esc twice stops acting for 30 seconds. In the background the
 * person keeps their mouse and keyboard; a tool that needs them asks each time. Elsewhere, acting tools wait while the
 * person is using them, and say so.
 */
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { act, type Asker } from "../agent/act.ts";
import { NEEDS_SCREEN, type Command } from "../agent/commands.ts";
import { actionsText } from "../apps/catalog.ts";
import { inBackground } from "../agent/loop.ts";
import { observe, type Observation } from "../agent/observe.ts";
import { observationText } from "../agent/prompt.ts";
import { runTask } from "../agent/loop.ts";
import { reportFor, summary } from "../activity/report.ts";
import { dayOf, type Store } from "../activity/store.ts";
import type { Model } from "../models/types.ts";
import type { Policy } from "../policy.ts";
import type { Platform, Watcher } from "../platform/types.ts";
import { VERSION } from "../version.ts";

export const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

type Json = Record<string, unknown>;
type Rpc = { jsonrpc: "2.0"; id?: string | number | null; method?: string; params?: Json };
type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

const obj = (properties: Json, required: string[] = []) => ({ type: "object", properties, required, additionalProperties: false });

export const TOOLS = [
  { name: "screenshot", description: "A picture of the main screen, with hidden applications and private browser windows left out, plus the application in front and the elements in its window. Coordinates for click are pixels in this picture.", inputSchema: obj({ max_width: { type: "integer", minimum: 320, maximum: 2560 } }) },
  { name: "screen_elements", description: "The buttons, fields and labels in the window in front (accessibility), numbered for click. No picture is taken.", inputSchema: obj({}) },
  { name: "click", description: "Click at x,y (pixels in the last screenshot) or on an element number. Goes through Jarvis's safety gate: send, delete, pay, submit, post and approve wait for the person.", inputSchema: obj({ x: { type: "number" }, y: { type: "number" }, element: { type: "integer", minimum: 1 }, button: { type: "string", enum: ["left", "right"] }, double: { type: "boolean" } }) },
  { name: "type", description: "Type text into whatever has the keyboard. Typing into a password field waits for the person.", inputSchema: obj({ text: { type: "string", maxLength: 5000 } }, ["text"]) },
  { name: "key", description: "Press a key or combination, such as enter, esc or cmd+s.", inputSchema: obj({ keys: { type: "string" } }, ["keys"]) },
  { name: "scroll", description: "Scroll up, down, left or right by a number of lines.", inputSchema: obj({ direction: { type: "string", enum: ["up", "down", "left", "right"] }, amount: { type: "integer", minimum: 1, maximum: 50 } }, ["direction"]) },
  { name: "open_app", description: "Open an application by name.", inputSchema: obj({ name: { type: "string" } }, ["name"]) },
  { name: "activity_summary", description: "The person's activity for a day, from the record on this computer: active and idle time, time by app and site, focus sessions, app switches, and what Jarvis did. In plain words and numbers.", inputSchema: obj({ date: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" } }) },
  { name: "run_task", description: "Give Jarvis a whole task to do with the model the person chose in Jarvis. Dry run unless the server was started with --live. Guide mode points and explains without acting.", inputSchema: obj({ task: { type: "string", maxLength: 2000 }, mode: { type: "string", enum: ["dry", "drive", "guide"] } }, ["task"]) },
] as const;

const app = { type: "string", description: "The application whose window to work in, in front or behind others." };
/** Offered where the platform can work in the background. */
export const BACKGROUND_TOOLS = (actions: string) => [
  { name: "press_element", description: "Press a button, link, checkbox, tab or row in the background, by its number from the last screenshot or screen_elements. The person's mouse is not used.", inputSchema: obj({ element: { type: "integer", minimum: 1 } }, ["element"]) },
  { name: "set_field", description: "Put text in a field in the background, by its number. how: replace (default) or append.", inputSchema: obj({ element: { type: "integer", minimum: 1 }, text: { type: "string", maxLength: 20000 }, how: { type: "string", enum: ["replace", "append"] } }, ["element", "text"]) },
  { name: "choose_menu", description: 'Choose a menu item in the background, for example ["File", "New Note"] in Notes.', inputSchema: obj({ app, path: { type: "array", items: { type: "string" }, minItems: 2, maxItems: 6 } }, ["app", "path"]) },
  { name: "start_app", description: "Open an application without bringing it to the front.", inputSchema: obj({ name: { type: "string" } }, ["name"]) },
  { name: "app_action", description: `Work through an application directly, in the background. Sending and deleting wait for the person. Actions and their arguments:\n${actions}`, inputSchema: obj({ action: { type: "string" }, args: { type: "object" } }, ["action"]) },
  { name: "run_shortcut", description: "Run one of the person's Shortcuts by name. Always waits for the person.", inputSchema: obj({ name: { type: "string" }, input: { type: "string", maxLength: 5000 } }, ["name"]) },
] as const;

export type McpOptions = {
  platform: Platform;
  policy: Policy;
  store: Store;
  live: boolean;
  /** The model for run_task; built when first needed. */
  model: () => Promise<Model>;
  ask?: Asker;
  maxSteps?: number;
};

export class McpServer {
  private readonly o: McpOptions;
  private readonly session = `mcp-${randomUUID()}`;
  private step = 0;
  private obs: Observation | null = null;
  /** The application being worked in, named by the last look. */
  private working: string | null = null;
  private readonly executed = new Set<string>();
  private watcher: Watcher | null = null;
  private watchError: string | null = null;
  private stoppedUntil = 0;
  private lastPersonInput = 0;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(o: McpOptions) { this.o = o; }

  private get bg() { return this.o.platform.background; }
  private tools(): readonly { name: string; description: string; inputSchema: Json }[] {
    if (!this.bg) return TOOLS;
    const look = { app };
    return [...TOOLS.map((t) => (t.name === "screenshot"
      ? { ...t, description: "A picture of one application's window, even behind other windows, plus its elements, numbered. Name the application, or leave it out for the one in front. Hidden applications and private browser windows give nothing. Coordinates for click are pixels in this picture.", inputSchema: obj({ ...look, max_width: { type: "integer", minimum: 320, maximum: 2560 } }) }
      : t.name === "screen_elements" ? { ...t, description: "The buttons, fields and labels in one application's window, numbered. No picture is taken.", inputSchema: obj(look) }
      : ["click", "type", "key", "scroll"].includes(t.name) ? { ...t, description: `${t.description} Uses the person's own mouse or keyboard, so it asks them every time: prefer press_element, set_field, choose_menu or app_action.` }
      : t)), ...BACKGROUND_TOOLS(actionsText(this.bg))];
  }
  private async look(opts: { maxWidth?: number; picture?: boolean }, name: unknown): Promise<Observation> {
    if (typeof name === "string" && name.trim()) this.working = name.trim();
    const o = await observe(this.o.platform, this.o.policy, { ...opts, ...(this.bg ? { app: this.working } : {}) });
    if (o.target) this.working = o.target.app;
    return o;
  }

  private get mode() { return this.o.live ? ("drive" as const) : ("dry" as const); }
  private ask: Asker = async (req) => (this.o.ask ? this.o.ask(req) : (await this.o.platform.confirm(req)) === true);

  async startWatching() {
    if (!this.o.live || this.watcher) return;
    try {
      this.watcher = await this.o.platform.watch((e) => {
        if (e.t === "stop") this.stoppedUntil = Date.now() + 30_000;
        else if (e.t === "input") this.lastPersonInput = Date.now();
      });
    } catch (e) { this.watchError = (e as Error).message; }
  }
  stop() { this.watcher?.stop(); }

  /** One message in, the reply out (null for a notification). Calls are handled one at a time. */
  handle(msg: Rpc): Promise<Json | null> {
    const run = this.queue.then(() => this.handleOne(msg));
    this.queue = run.catch(() => {});
    return run;
  }

  private async handleOne(msg: Rpc): Promise<Json | null> {
    const reply = (result: unknown) => ({ jsonrpc: "2.0", id: msg.id ?? null, result });
    const error = (code: number, message: string) => ({ jsonrpc: "2.0", id: msg.id ?? null, error: { code, message } });
    if (msg?.jsonrpc !== "2.0" || typeof msg.method !== "string") return msg?.id === undefined ? null : error(-32600, "Invalid request.");
    const isNotification = msg.id === undefined;
    switch (msg.method) {
      case "initialize": {
        const asked = String(msg.params?.protocolVersion ?? "");
        return reply({
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "jarvis", title: "Jarvis by Ferrata Labs", version: VERSION },
          instructions: this.o.live
            ? "Jarvis acts on this computer. Every action passes Jarvis's safety gate; consequential ones wait for the person. Esc twice stops it."
            : "Jarvis is in dry run: tools that act say what they would do and do nothing. Start it with --live to act.",
        });
      }
      case "ping": return reply({});
      case "tools/list": return reply({ tools: this.tools() });
      case "tools/call": {
        const name = String(msg.params?.name ?? "");
        const args = (msg.params?.arguments ?? {}) as Json;
        if (!this.tools().some((t) => t.name === name)) return error(-32602, `Unknown tool: ${name}`);
        try {
          const content = await this.call(name, args);
          return reply({ content: content.content, isError: content.isError ?? false });
        } catch (e) {
          return reply({ content: [{ type: "text", text: (e as Error).message }], isError: true });
        }
      }
      default:
        if (msg.method.startsWith("notifications/") || isNotification) return null;
        return error(-32601, `Method not found: ${msg.method}`);
    }
  }

  private text(t: string, isError = false) { return { content: [{ type: "text", text: t }] as Content[], isError }; }

  private async acting(command: Command) {
    let c = command;
    if (this.bg) {
      // These name an element or a place in the last look: look again when there is none.
      if (!this.obs && (NEEDS_SCREEN.has(c.op) || c.op === "tap" || c.op === "fill")) {
        if (c.op === "tap" || c.op === "fill") return this.text("Look first (screenshot or screen_elements): the window may have changed, and element numbers from before no longer count.", true);
        this.obs = await this.look({ picture: false }, null);
      }
      if (this.obs) c = inBackground(c, this.obs, "");
      if (command.op === "open") c = command;
    }
    if (this.o.live) {
      if (!this.watcher) return this.text(`Jarvis will not act: it cannot watch for Esc twice or for the person taking over. ${this.watchError ?? ""}`.trim(), true);
      if (Date.now() < this.stoppedUntil) return this.text("Stopped: the person pressed Esc twice. Acting tools are refused for 30 seconds.", true);
      if (!this.bg && Date.now() - this.lastPersonInput < 2000) return this.text("Paused: the person is using the keyboard or mouse. Try again in a moment.", true);
    }
    this.step++;
    const r = await act(c, { platform: this.o.platform, policy: this.o.policy, store: this.o.store, mode: this.mode, ask: this.ask, obs: this.obs, task: this.session, step: this.step, index: 0, executed: this.executed, background: this.bg, stopped: () => Date.now() < this.stoppedUntil });
    this.o.store.turn("mcp.tool", `${c.op}: ${r.outcome}`, { task: this.session, tool: c.op, decision: r.verdict.decision, outcome: r.outcome }, "agent");
    // The screen changed: element numbers from before no longer count.
    if (r.outcome === "done") this.obs = null;
    if (r.outcome === "done" && (c.op === "start" || c.op === "open" || (c.op === "menu" && c.app))) this.working = c.app!;
    const prefix = this.mode === "dry" ? "Dry run. " : "";
    const ok = r.outcome === "done" || r.outcome === "planned" || r.outcome === "noop";
    return this.text(`${prefix}${r.text}${r.output ? `\n${r.output}` : ""}\nGate: ${r.verdict.decision}. ${r.verdict.reason}`, !ok);
  }

  async call(name: string, a: Json): Promise<{ content: Content[]; isError?: boolean }> {
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
    switch (name) {
      case "screenshot": {
        this.obs = await this.look({ maxWidth: num(a.max_width) ?? 1280 }, a.app);
        const content: Content[] = [{ type: "text", text: observationText("(from the MCP client)", this.mode, this.obs) }];
        if (this.obs.frame) content.unshift({ type: "image", data: this.obs.frame.bytes.toString("base64"), mimeType: this.obs.frame.mime });
        return { content };
      }
      case "screen_elements": {
        this.obs = await this.look({ picture: false }, a.app);
        return this.text(observationText("(from the MCP client)", this.mode, this.obs));
      }
      case "click": {
        const el = num(a.element);
        const x = num(a.x), y = num(a.y);
        if (el === null && (x === null || y === null)) return this.text("click needs x and y, or element.", true);
        return this.acting({ op: "click", target: el !== null ? { kind: "element", id: el } : { kind: "xy", x: x!, y: y! }, button: a.button === "right" ? "right" : "left", count: a.double === true ? 2 : 1 });
      }
      case "type": return typeof a.text === "string" ? this.acting({ op: "type", text: a.text }) : this.text("type needs text.", true);
      case "key": return typeof a.keys === "string" && /^[a-z0-9+\-=[\];',./\\`]+$/i.test(a.keys) ? this.acting({ op: "press", combo: a.keys.toLowerCase() }) : this.text("key needs keys, like cmd+s.", true);
      case "scroll": {
        const d = a.direction;
        if (d !== "up" && d !== "down" && d !== "left" && d !== "right") return this.text("scroll needs a direction.", true);
        return this.acting({ op: "scroll", direction: d, amount: Math.min(Math.max(num(a.amount) ?? 5, 1), 50) });
      }
      case "open_app": return typeof a.name === "string" && a.name.trim() ? this.acting({ op: "open", app: a.name.trim() }) : this.text("open_app needs a name.", true);
      case "press_element": return num(a.element) !== null ? this.acting({ op: "tap", id: num(a.element)! }) : this.text("press_element needs element.", true);
      case "set_field": return num(a.element) !== null && typeof a.text === "string" ? this.acting({ op: "fill", id: num(a.element)!, text: a.text, how: a.how === "append" ? "append" : "replace" }) : this.text("set_field needs element and text.", true);
      case "choose_menu": {
        const path = Array.isArray(a.path) ? a.path.filter((x): x is string => typeof x === "string" && !!x.trim()) : [];
        return path.length >= 2 && typeof a.app === "string" ? this.acting({ op: "menu", path, app: a.app }) : this.text("choose_menu needs app and a path of two or more names.", true);
      }
      case "start_app": return typeof a.name === "string" && a.name.trim() ? this.acting({ op: "start", app: a.name.trim() }) : this.text("start_app needs a name.", true);
      case "app_action": return typeof a.action === "string" ? this.acting({ op: "app", action: a.action, args: a.args && typeof a.args === "object" && !Array.isArray(a.args) ? (a.args as Record<string, unknown>) : {} }) : this.text("app_action needs action.", true);
      case "run_shortcut": return typeof a.name === "string" && a.name.trim() ? this.acting({ op: "shortcut", name: a.name.trim(), ...(typeof a.input === "string" ? { input: a.input } : {}) }) : this.text("run_shortcut needs a name.", true);
      case "activity_summary": {
        const date = typeof a.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(a.date) ? a.date : dayOf(new Date());
        const r = reportFor(this.o.store, date);
        const numbers = { date, activeSeconds: r.activeSeconds, idleSeconds: r.idleSeconds, byApp: r.byApp.slice(0, 10), bySite: r.bySite.slice(0, 10), focus: r.focus, switchesPerActiveHour: r.switchesPerActiveHour, agentSeconds: r.agent.seconds, agentTasks: r.agent.tasks.length };
        return this.text(`${summary(r).join("\n")}\n\n${JSON.stringify(numbers, null, 2)}`);
      }
      case "run_task": {
        if (typeof a.task !== "string" || !a.task.trim()) return this.text("run_task needs a task.", true);
        const asked = a.mode === "drive" || a.mode === "guide" || a.mode === "dry" ? a.mode : this.mode;
        const mode = asked === "drive" && !this.o.live ? "dry" : asked;
        const model = await this.o.model();
        const lines: string[] = [];
        const r = await runTask({
          task: a.task.trim(), mode, model, platform: this.o.platform, policy: this.o.policy, store: this.o.store, ask: this.ask, maxSteps: this.o.maxSteps,
          report: (e) => {
            if (e.t === "plan") lines.push(...e.lines.map((l) => `plan: ${l}`));
            else if (e.t === "command") lines.push(`${e.command}: ${e.decision}, ${e.outcome}${e.text ? ` (${e.text})` : ""}`);
            else if (e.t === "say") lines.push(`says: ${e.text}`);
          },
        });
        const note = asked === "drive" && !this.o.live ? "The server is in dry run, so this ran as a dry run. " : "";
        return this.text(`${note}${r.status}: ${r.summary}\n${lines.join("\n")}`, r.status === "failed" || r.status === "refused");
      }
    }
    return this.text(`Unknown tool: ${name}`, true);
  }
}

/** Serve over standard input and output until input closes. Nothing else is ever written to standard output. */
export async function serveStdio(server: McpServer): Promise<void> {
  await server.startWatching();
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const pending: Promise<void>[] = [];
  for await (const line of rl) {
    if (!line.trim()) continue;
    let msg: Rpc;
    try { msg = JSON.parse(line); } catch {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error." } }) + "\n");
      continue;
    }
    pending.push(server.handle(msg).then((r) => { if (r) process.stdout.write(JSON.stringify(r) + "\n"); }));
  }
  await Promise.all(pending);
  server.stop();
}
