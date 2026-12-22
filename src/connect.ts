/**
 * "Use Jarvis from Claude, ChatGPT or Codex": add Jarvis's MCP server to the person's own assistant, so their own
 * plan drives Jarvis. Anthropic does not offer claude.ai sign-in to other apps, so this is how a Claude subscriber uses
 * their plan with Jarvis.
 *
 *   Claude Code     claude mcp add --scope user jarvis -- <jarvis> mcp [--live]
 *   Codex           codex mcp add jarvis -- <jarvis> mcp [--live]
 *   Claude Desktop  its claude_desktop_config.json: merged (other servers and settings kept), a dated backup first
 *
 * Each command is shown before it runs, and nothing is written until the person says yes (setup's second click, or
 * `jarvis connect` at a terminal). Every tool Jarvis offers still goes through its gate.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { childPath, findProgram } from "./models/codex.ts";
import { realSys, type Sys } from "./platform/run.ts";

export type Target = "claude-code" | "codex" | "claude-desktop";
export const TARGETS: readonly Target[] = ["claude-code", "codex", "claude-desktop"];
export const TARGET_NAMES: Record<Target, string> = { "claude-code": "Claude Code", codex: "Codex (ChatGPT)", "claude-desktop": "Claude Desktop" };

export type Plan = {
  target: Target;
  name: string;
  available: boolean;
  /** Already has a server called jarvis. */
  connected: boolean;
  /** What will run or be written, shown to the person before anything happens. */
  shows: string;
  detail: string;
};

/** How an assistant starts Jarvis's MCP server: the installed program, or the source tree's bin/jarvis. */
export function jarvisCommand(): string {
  let sea = false;
  try {
    // Present only inside the built single executable.
    const req = typeof require === "function" ? require : null;
    sea = !!req && (req("node:sea") as { isSea(): boolean }).isSea();
  } catch { sea = false; }
  if (sea) return process.execPath;
  let here: string | undefined;
  try { here = import.meta.dirname; } catch { here = undefined; }
  return join(here ?? process.cwd(), "..", "bin", "jarvis");
}

export const serverArgs = (live: boolean) => (live ? ["mcp", "--live"] : ["mcp"]);
const quote = (s: string) => (/^[A-Za-z0-9_./:=@+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
export const shell = (cmd: string, args: string[]) => [cmd, ...args].map(quote).join(" ");

export function desktopConfigPath(home: string = homedir()): string {
  return join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json");
}

export function cliArgs(target: "claude-code" | "codex", jarvis: string, live: boolean): string[] {
  return target === "claude-code"
    ? ["mcp", "add", "--scope", "user", "jarvis", "--", jarvis, ...serverArgs(live)]
    : ["mcp", "add", "jarvis", "--", jarvis, ...serverArgs(live)];
}

export async function plan(o: { jarvis: string; live: boolean; sys?: Sys; home?: string }): Promise<Plan[]> {
  const sys = o.sys ?? realSys;
  const out: Plan[] = [];
  for (const target of ["claude-code", "codex"] as const) {
    const prog = findProgram(target === "claude-code" ? "claude" : "codex", sys);
    const name = TARGET_NAMES[target];
    if (!prog) { out.push({ target, name, available: false, connected: false, shows: "", detail: `${name} is not installed on this computer.` }); continue; }
    const got = await sys.run(prog, ["mcp", "get", "jarvis"], { timeoutMs: 20000, env: childPath(prog, sys) });
    const connected = got.ok;
    out.push({ target, name, available: true, connected, shows: shell(prog, cliArgs(target, o.jarvis, o.live)), detail: connected ? `${name} already has a server called jarvis. Remove it there first to change it.` : `Adds Jarvis to ${name} for your user, so ${name} can use it in any folder.` });
  }
  const file = desktopConfigPath(o.home);
  const installed = existsSync(dirname(file));
  let connected = false;
  if (existsSync(file)) { try { connected = !!JSON.parse(readFileSync(file, "utf8"))?.mcpServers?.jarvis; } catch { connected = false; } }
  out.push({
    target: "claude-desktop", name: TARGET_NAMES["claude-desktop"], available: installed, connected,
    shows: installed ? `Add to ${file}:\n${JSON.stringify({ mcpServers: { jarvis: { command: o.jarvis, args: serverArgs(o.live) } } }, null, 2)}` : "",
    detail: !installed ? "Claude Desktop is not installed on this computer." : connected ? "Claude Desktop already has a server called jarvis." : "Merges Jarvis into Claude Desktop's settings, keeping everything else, after saving a backup. Restart Claude Desktop to use it.",
  });
  return out;
}

/** Merge Jarvis into Claude Desktop's config: a backup first, everything else kept, written in one step. */
export function connectDesktop(jarvis: string, live: boolean, home: string = homedir(), now: Date = new Date()): { ok: boolean; message: string; backup?: string } {
  const file = desktopConfigPath(home);
  if (!existsSync(dirname(file))) return { ok: false, message: "Claude Desktop is not installed on this computer." };
  let config: Record<string, unknown> = {};
  let backup: string | undefined;
  if (existsSync(file)) {
    const text = readFileSync(file, "utf8");
    try { config = text.trim() ? JSON.parse(text) : {}; } catch { return { ok: false, message: `Claude Desktop's settings file is not valid JSON, so Jarvis did not touch it: ${file}` }; }
    if (!config || typeof config !== "object" || Array.isArray(config)) return { ok: false, message: "Claude Desktop's settings file is not a JSON object, so Jarvis did not touch it." };
    backup = `${file}.jarvis-backup-${now.toISOString().replace(/[:.]/g, "-")}`;
    copyFileSync(file, backup);
  }
  const servers = (config.mcpServers && typeof config.mcpServers === "object" && !Array.isArray(config.mcpServers)) ? config.mcpServers as Record<string, unknown> : {};
  if (servers.jarvis) return { ok: false, message: "Claude Desktop already has a server called jarvis. Nothing was changed.", backup };
  const next = { ...config, mcpServers: { ...servers, jarvis: { command: jarvis, args: serverArgs(live) } } };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.jarvis-tmp`, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
  renameSync(`${file}.jarvis-tmp`, file);
  return { ok: true, message: `Added Jarvis to Claude Desktop${backup ? `. Backup: ${backup}` : ""}. Restart Claude Desktop to use it.`, backup };
}

/** Connect one assistant. The caller has shown the plan and has the person's yes. */
export async function connect(target: Target, o: { jarvis: string; live: boolean; sys?: Sys; home?: string }): Promise<{ ok: boolean; message: string }> {
  const sys = o.sys ?? realSys;
  if (target === "claude-desktop") return connectDesktop(o.jarvis, o.live, o.home);
  const prog = findProgram(target === "claude-code" ? "claude" : "codex", sys);
  if (!prog) return { ok: false, message: `${TARGET_NAMES[target]} is not installed on this computer.` };
  const r = await sys.run(prog, cliArgs(target, o.jarvis, o.live), { timeoutMs: 30000, env: childPath(prog, sys) });
  const said = `${r.out}\n${r.err}`.trim().split("\n").filter(Boolean).slice(-2).join(" ").slice(0, 300);
  return r.ok
    ? { ok: true, message: `Added Jarvis to ${TARGET_NAMES[target]}. Ask it to use Jarvis, for example: "Use Jarvis to take a screenshot".` }
    : { ok: false, message: `${TARGET_NAMES[target]} did not add Jarvis${said ? `: ${said}` : "."}` };
}
