/**
 * Jarvis as an MCP server, over standard input and output, one JSON-RPC message a line. Written by hand: no SDK.
 *
 * Tools: screenshot, screen_elements, click, type, key, scroll, open_app, activity_summary, run_task. Every tool
 * that acts goes through the same gate as the agent loop. The server starts in dry run: tools that act say what they
 * would do and do nothing, unless it was started with --live. Confirmations go to the person in a window of
 * Jarvis's own, never to the model that called the tool. Esc twice stops acting for 30 seconds; while the person is
 * using the keyboard or mouse, acting tools wait their turn and say so.
 */
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { act, type Asker } from "../agent/act.ts";
import type { Command } from "../agent/commands.ts";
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
  private readonly executed = new Set<string>();
  private watcher: Watcher | null = null;
  private watchError: string | null = null;
  private stoppedUntil = 0;
  private lastPersonInput = 0;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(o: McpOptions) { this.o = o; }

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
      case "tools/list": return reply({ tools: TOOLS });
      case "tools/call": {
        const name = String(msg.params?.name ?? "");
        const args = (msg.params?.arguments ?? {}) as Json;
        if (!TOOLS.some((t) => t.name === name)) return error(-32602, `Unknown tool: ${name}`);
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

  private async acting(c: Command) {
    if (this.o.live) {
      if (!this.watcher) return this.text(`Jarvis will not act: it cannot watch for Esc twice or for the person taking over. ${this.watchError ?? ""}`.trim(), true);
      if (Date.now() < this.stoppedUntil) return this.text("Stopped: the person pressed Esc twice. Acting tools are refused for 30 seconds.", true);
      if (Date.now() - this.lastPersonInput < 2000) return this.text("Paused: the person is using the keyboard or mouse. Try again in a moment.", true);
    }
    this.step++;
    const r = await act(c, { platform: this.o.platform, policy: this.o.policy, store: this.o.store, mode: this.mode, ask: this.ask, obs: this.obs, task: this.session, step: this.step, index: 0, executed: this.executed });
    this.o.store.turn("mcp.tool", `${c.op}: ${r.outcome}`, { task: this.session, tool: c.op, decision: r.verdict.decision, outcome: r.outcome }, "agent");
    // The screen changed: element numbers from before no longer count.
    if (r.outcome === "done") this.obs = null;
    const prefix = this.mode === "dry" ? "Dry run. " : "";
    const ok = r.outcome === "done" || r.outcome === "planned" || r.outcome === "noop";
    return this.text(`${prefix}${r.text}${r.output ? `\n${r.output}` : ""}\nGate: ${r.verdict.decision}. ${r.verdict.reason}`, !ok);
  }

  async call(name: string, a: Json): Promise<{ content: Content[]; isError?: boolean }> {
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
    switch (name) {
      case "screenshot": {
        this.obs = await observe(this.o.platform, this.o.policy, { maxWidth: num(a.max_width) ?? 1280 });
        const content: Content[] = [{ type: "text", text: observationText("(from the MCP client)", this.mode, this.obs) }];
        if (this.obs.frame) content.unshift({ type: "image", data: this.obs.frame.bytes.toString("base64"), mimeType: this.obs.frame.mime });
        return { content };
      }
      case "screen_elements": {
        this.obs = await observe(this.o.platform, this.o.policy, { picture: false });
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
