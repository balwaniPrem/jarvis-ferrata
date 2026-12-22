/**
 * How Jarvis reaches the operating system: a program run directly (never through a shell) with a timeout, optional
 * bytes on its standard input, and a look along PATH. Every platform takes one of these, so a test hands in recorded
 * answers and nothing real is called. A program that is missing, fails or runs long is an answer here, never an
 * exception.
 */
import { execFile, spawn } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";

export type Ran = {
  ok: boolean;
  out: string;
  bytes: Buffer;
  err: string;
  /** True when the program is not on this computer. */
  missing: boolean;
};
export type RunOptions = { timeoutMs?: number; input?: string | Buffer; maxBytes?: number; env?: Record<string, string> };

export type Sys = {
  run(cmd: string, args: string[], opts?: RunOptions): Promise<Ran>;
  /** Whether a program is on PATH (or, given a path, can be run). */
  has(cmd: string): boolean;
  env: Record<string, string | undefined>;
};

export function realRun(cmd: string, args: string[], opts: RunOptions = {}): Promise<Ran> {
  return new Promise((resolve) => {
    if (opts.input === undefined) {
      execFile(cmd, args, { timeout: opts.timeoutMs ?? 5000, maxBuffer: opts.maxBytes ?? 32 * 1024 * 1024, encoding: "buffer", windowsHide: true, env: opts.env ? { ...process.env, ...opts.env } : process.env }, (error, stdout, stderr) => {
        const bytes = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout ?? "");
        resolve({ ok: !error, out: bytes.toString("utf8"), bytes, err: Buffer.isBuffer(stderr) ? stderr.toString("utf8") : String(stderr ?? ""), missing: (error as NodeJS.ErrnoException | null)?.code === "ENOENT" });
      });
      return;
    }
    // With input: spawn, write the input to stdin, collect both streams. Still no shell.
    let child;
    try { child = spawn(cmd, args, { windowsHide: true, stdio: ["pipe", "pipe", "pipe"], env: opts.env ? { ...process.env, ...opts.env } : process.env }); } catch { return resolve({ ok: false, out: "", bytes: Buffer.alloc(0), err: "", missing: true }); }
    const out: Buffer[] = [], err: Buffer[] = [];
    let done = false;
    const finish = (r: Ran) => { if (!done) { done = true; clearTimeout(timer); resolve(r); } };
    const timer = setTimeout(() => { child.kill("SIGKILL"); finish({ ok: false, out: "", bytes: Buffer.alloc(0), err: "timed out", missing: false }); }, opts.timeoutMs ?? 5000);
    child.stdout.on("data", (b: Buffer) => out.push(b));
    child.stderr.on("data", (b: Buffer) => err.push(b));
    child.on("error", (e: NodeJS.ErrnoException) => finish({ ok: false, out: "", bytes: Buffer.alloc(0), err: e.message, missing: e.code === "ENOENT" }));
    child.on("close", (code) => { const bytes = Buffer.concat(out); finish({ ok: code === 0, out: bytes.toString("utf8"), bytes, err: Buffer.concat(err).toString("utf8"), missing: false }); });
    child.stdin.on("error", () => { /* the program closed its input early; its exit code says the rest */ });
    child.stdin.end(opts.input);
  });
}

export function onPath(cmd: string, env: Record<string, string | undefined> = process.env): boolean {
  if (cmd.includes("/") || cmd.includes("\\")) { try { accessSync(cmd, constants.X_OK); return true; } catch { return false; } }
  const exts = process.platform === "win32" ? ["", ".exe", ".cmd", ".bat"] : [""];
  for (const dir of (env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    for (const ext of exts) { try { accessSync(join(dir, cmd + ext), constants.X_OK); return true; } catch { /* not here */ } }
  }
  return false;
}

export const realSys: Sys = { run: realRun, has: (c) => onPath(c), env: process.env };
