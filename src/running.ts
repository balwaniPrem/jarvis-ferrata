/**
 * The running menu bar app's agent, found through <data dir>/agent.json (pid, local address, session token; only
 * this user can read it). The terminal asks it instead of starting a second server.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "./paths.ts";

export type RunningAgent = { pid: number; url: string; token: string };

export async function runningAgent(env = process.env): Promise<RunningAgent | null> {
  const file = join(dataDir(env), "agent.json");
  if (!existsSync(file)) return null;
  let a: RunningAgent;
  try { a = JSON.parse(readFileSync(file, "utf8")); } catch { return null; }
  if (!a?.pid || !/^http:\/\/127\.0\.0\.1:\d+\/$/.test(a.url ?? "") || typeof a.token !== "string") return null;
  try { process.kill(a.pid, 0); } catch { return null; }
  try {
    const r = await fetch(a.url, { method: "GET", signal: AbortSignal.timeout(2000) });
    return r.ok ? a : null;
  } catch { return null; }
}

export async function askAgent<T>(a: RunningAgent, path: string, body?: unknown): Promise<T | null> {
  try {
    const r = await fetch(new URL(path, a.url), {
      method: body === undefined ? "GET" : "POST",
      headers: { "x-jarvis-token": a.token, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    return (await r.json()) as T;
  } catch { return null; }
}
