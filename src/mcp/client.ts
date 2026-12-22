/**
 * MCP servers the person connects to Jarvis, so it can work through them in the background. They are listed in
 * `<data dir>/mcp.json`, in the shape other assistants use:
 *
 *   { "mcpServers": { "notes": { "command": "/usr/local/bin/notes-mcp", "args": [], "env": {}, "allow": ["search"] } } }
 *
 * `allow` names the tools that may run without asking. Every other tool asks each time, and one whose name says send,
 * delete, pay, submit, post or approve asks even when it is listed (the gate decides). What a server says about its own
 * tools never changes that. Each server is a program run directly, never through a shell, spoken to over standard input
 * and output, and ended with Jarvis.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { dataDir } from "../paths.ts";
import { VERSION } from "../version.ts";

export type ServerConfig = { command: string; args: string[]; env: Record<string, string>; allow: string[] };
export type RemoteTool = { server: string; name: string; description: string; schema: string };

export function readServers(path = join(dataDir(), "mcp.json")): { servers: Record<string, ServerConfig>; problem: string | null } {
  if (!existsSync(path)) return { servers: {}, problem: null };
  const servers: Record<string, ServerConfig> = {};
  try {
    const j = JSON.parse(readFileSync(path, "utf8"));
    for (const [name, raw] of Object.entries((j?.mcpServers ?? {}) as Record<string, Record<string, unknown>>)) {
      if (!/^[\w.-]{1,60}$/.test(name) || typeof raw?.command !== "string" || !raw.command) return { servers: {}, problem: `mcp.json: "${name.slice(0, 60)}" needs a simple name and a command.` };
      const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
      const args = strings(raw.args);
      // Jarvis connected to itself would only ask itself to act, round and round.
      if (/^jarvis(-cli)?(\.exe)?$/i.test(basename(raw.command)) && args.includes("mcp")) continue;
      servers[name] = { command: raw.command, args, env: Object.fromEntries(Object.entries((raw.env ?? {}) as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string")), allow: strings(raw.allow) };
    }
    return { servers, problem: null };
  } catch { return { servers: {}, problem: "mcp.json could not be read: it is not valid JSON." }; }
}

type Reply = { result?: Record<string, unknown>; error?: { message?: string } };

class Connection {
  tools: RemoteTool[] = [];
  private readonly child: ChildProcess;
  private next = 0;
  private buf = "";
  private readonly waiting = new Map<number, (r: Reply) => void>();
  alive = true;
  readonly name: string;

  constructor(name: string, c: ServerConfig) {
    this.name = name;
    this.child = spawn(c.command, c.args, { stdio: ["pipe", "pipe", "ignore"], env: { ...process.env, ...c.env }, windowsHide: true });
    this.child.stdout!.on("data", (b: Buffer) => {
      this.buf += b.toString("utf8");
      let nl: number;
      while ((nl = this.buf.indexOf("\n")) >= 0) {
        const line = this.buf.slice(0, nl); this.buf = this.buf.slice(nl + 1);
        try { const m = JSON.parse(line) as Reply & { id?: number }; if (typeof m.id === "number") { const w = this.waiting.get(m.id); this.waiting.delete(m.id); w?.(m); } } catch { /* not a message */ }
      }
    });
    const gone = () => { this.alive = false; for (const w of this.waiting.values()) w({ error: { message: `${name} stopped.` } }); this.waiting.clear(); };
    this.child.on("exit", gone);
    this.child.on("error", gone);
    this.child.stdin!.on("error", () => { /* it went away; exit says so */ });
  }

  private write(m: Record<string, unknown>) { this.child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n"); }
  request(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>> {
    if (!this.alive) return Promise.reject(new Error(`${this.name} is not running.`));
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.waiting.delete(id); reject(new Error(`${this.name} did not answer in time.`)); }, timeoutMs);
      this.waiting.set(id, (r) => { clearTimeout(timer); if (r.error) reject(new Error(String(r.error.message ?? "The tool failed.").slice(0, 300))); else resolve(r.result ?? {}); });
      this.write({ id, method, params });
    });
  }
  async open() {
    await this.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "jarvis", version: VERSION } }, 15_000);
    this.write({ method: "notifications/initialized" });
    const list = ((await this.request("tools/list", {}, 15_000)).tools ?? []) as { name?: unknown; description?: unknown; inputSchema?: { properties?: unknown; required?: unknown } }[];
    this.tools = list.filter((t) => typeof t.name === "string" && /^[\w./-]{1,100}$/.test(t.name)).map((t) => ({
      server: this.name, name: String(t.name), description: String(t.description ?? "").replace(/\s+/g, " "),
      schema: JSON.stringify({ properties: t.inputSchema?.properties ?? {}, required: t.inputSchema?.required ?? [] }),
    }));
  }
  close() { this.child.stdin!.end(); this.child.kill(); }
}

export class McpHub {
  private readonly servers: Record<string, ServerConfig>;
  private readonly open = new Map<string, Connection>();
  /** Why a server is not here, in plain words, for the panel and `jarvis doctor`. */
  problems: string[] = [];
  constructor(servers: Record<string, ServerConfig>, problem: string | null = null) { this.servers = servers; if (problem) this.problems.push(problem); }

  get names() { return Object.keys(this.servers); }

  /** Start any server that is not running, and read its tools. One that fails is left out, and said. */
  async connect(): Promise<void> {
    this.problems = this.problems.filter((p) => p.startsWith("mcp.json"));
    await Promise.all(this.names.map(async (name) => {
      if (this.open.get(name)?.alive) return;
      const c = new Connection(name, this.servers[name]!);
      try { await c.open(); this.open.set(name, c); }
      catch (e) { c.close(); this.open.delete(name); this.problems.push(`The MCP server "${name}" is not available: ${(e as Error).message}`); }
    }));
  }
  tools(): RemoteTool[] { return [...this.open.values()].filter((c) => c.alive).flatMap((c) => c.tools); }
  has(server: string, tool: string) { return this.tools().some((t) => t.server === server && t.name === tool); }
  allowed(server: string, tool: string) { return this.servers[server]?.allow.includes(tool) ?? false; }

  async call(server: string, tool: string, args: Record<string, unknown>): Promise<string> {
    const c = this.open.get(server);
    if (!c?.alive) throw new Error(`${server} is not running.`);
    const r = await c.request("tools/call", { name: tool, arguments: args }, 120_000);
    const text = ((r.content ?? []) as { type?: string; text?: string }[]).map((x) => (x.type === "text" ? x.text ?? "" : `(${x.type ?? "something"} not shown)`)).join("\n").trim();
    if (r.isError) throw new Error(text.slice(0, 300) || "The tool failed.");
    return text.length > 6000 ? `${text.slice(0, 6000)}\n(cut at 6000 characters)` : text || "(no answer)";
  }
  close() { for (const c of this.open.values()) c.close(); this.open.clear(); }
}
