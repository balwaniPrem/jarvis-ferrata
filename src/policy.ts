/**
 * The policy: what Jarvis may act on, what always waits for the person, which commands it may run and which
 * applications are never captured. Two files, both JSON, both optional:
 *
 *   the person's own     <data dir>/policy.json
 *   the managed one      macOS /Library/Application Support/Jarvis/policy.json, Windows %ProgramData%\Jarvis\policy.json,
 *                        Linux /etc/jarvis/policy.json (an IT team pushes it; only an administrator can write it)
 *
 * The managed policy can only tighten: allowed apps and providers are intersected, hidden apps and what always waits
 * are joined, and when it lists commands, only its commands run. `"locked": true` ignores the person's file entirely.
 * A file that does not parse or does not fit the shape is refused with the reason, never half-read.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir, managedPolicyPath } from "./paths.ts";

/** Kinds of action that can be told to always wait for the person. Those in ALWAYS_WAIT wait whatever a file says. */
export const WAIT_KINDS = ["send", "delete", "pay", "submit", "post", "approve", "password", "quit", "logout", "close", "shortcut", "run", "open_app", "type", "key", "click", "scroll", "app", "screen", "run_shortcut", "mcp", "any"] as const;
export type WaitKind = (typeof WAIT_KINDS)[number];
/**
 * Always ask: send, delete, pay, submit, post, approve, typing a password; and quitting an app or forcing one to quit,
 * logging out or locking, closing a window with unsaved changes, and uncommon Command-Shift shortcuts. Also: using the
 * person's own mouse and keyboard while they work (screen), running one of their Shortcuts (run_shortcut: Jarvis cannot
 * see what is inside it) and a tool of a connected MCP server they have not marked as allowed (mcp).
 */
export const ALWAYS_WAIT: readonly WaitKind[] = ["send", "delete", "pay", "submit", "post", "approve", "password", "quit", "logout", "close", "shortcut", "screen", "run_shortcut", "mcp"];

export type AllowedCommand = {
  /** What the model calls it: `run <name> [args]`. */
  name: string;
  /** An absolute path to the program. Never a shell. */
  program: string;
  /** Fixed arguments, always passed first. */
  args: string[];
  /** Whether the model may add arguments, and the pattern each must match in full. Off unless set. */
  extraArgs?: { allowed: boolean; pattern: string; max?: number };
  description?: string;
  timeoutSeconds?: number;
};

export type Policy = {
  /** Applications Jarvis may act in and open. Null means any. */
  allowedApps: string[] | null;
  /** Applications never captured and never acted in. */
  hiddenApps: string[];
  alwaysWait: WaitKind[];
  /** Extra words that make a click wait, beyond the built-in ones (send, delete, pay ...). */
  waitWords: string[];
  allowedCommands: AllowedCommand[];
  /** Model providers that may be used. Null means any. */
  allowedProviders: string[] | null;
  activity: { enabled: boolean; idleAfterSeconds: number; sites: boolean; excludeApps: string[] };
  /** Where each value came from, for `jarvis policy`. */
  sources: string[];
};

export const DEFAULT_HIDDEN = ["1Password", "1Password 7", "Bitwarden", "Dashlane", "LastPass", "Keeper Password Manager", "Keychain Access", "Passwords", "KeePassXC"];

export function defaultPolicy(): Policy {
  return {
    allowedApps: null,
    hiddenApps: [...DEFAULT_HIDDEN],
    alwaysWait: [...ALWAYS_WAIT],
    waitWords: [],
    allowedCommands: [
      { name: "date", program: "/bin/date", args: [], description: "Print the date and time." },
      { name: "list-downloads", program: "/bin/ls", args: ["-1t", "~/Downloads"], description: "List the Downloads folder, newest first." },
    ],
    allowedProviders: null,
    activity: { enabled: true, idleAfterSeconds: 120, sites: true, excludeApps: [] },
    sources: ["built-in defaults"],
  };
}

export class PolicyError extends Error {}

type RawPolicy = Partial<{
  version: number; locked: boolean;
  allowedApps: string[] | null; hiddenApps: string[]; alwaysWait: string[]; waitWords: string[];
  allowedCommands: AllowedCommand[]; allowedProviders: string[] | null;
  activity: Partial<Policy["activity"]>;
}>;

const strings = (v: unknown, what: string): string[] => {
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string" || !x.trim())) throw new PolicyError(`${what} must be a list of names.`);
  return v.map((x: string) => x.trim());
};

/** Check a parsed file against the shape. Throws PolicyError with the reason in plain words. */
export function validate(raw: unknown, where: string): RawPolicy {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new PolicyError(`${where}: the policy must be a JSON object.`);
  const r = raw as Record<string, unknown>;
  const known = ["version", "locked", "allowedApps", "hiddenApps", "alwaysWait", "waitWords", "allowedCommands", "allowedProviders", "activity", "$comment"];
  const unknown = Object.keys(r).filter((k) => !known.includes(k));
  if (unknown.length) throw new PolicyError(`${where}: unknown setting ${unknown.map((k) => `"${k}"`).join(", ")}.`);
  if (r.version !== undefined && r.version !== 1) throw new PolicyError(`${where}: only version 1 is understood.`);
  const out: RawPolicy = {};
  if (r.locked !== undefined) { if (typeof r.locked !== "boolean") throw new PolicyError(`${where}: locked must be true or false.`); out.locked = r.locked; }
  if (r.allowedApps !== undefined) out.allowedApps = r.allowedApps === null ? null : strings(r.allowedApps, `${where}: allowedApps`);
  if (r.allowedProviders !== undefined) out.allowedProviders = r.allowedProviders === null ? null : strings(r.allowedProviders, `${where}: allowedProviders`);
  if (r.hiddenApps !== undefined) out.hiddenApps = strings(r.hiddenApps, `${where}: hiddenApps`);
  if (r.waitWords !== undefined) out.waitWords = strings(r.waitWords, `${where}: waitWords`).map((w) => w.toLowerCase());
  if (r.alwaysWait !== undefined) {
    const list = strings(r.alwaysWait, `${where}: alwaysWait`);
    const bad = list.filter((k) => !(WAIT_KINDS as readonly string[]).includes(k));
    if (bad.length) throw new PolicyError(`${where}: alwaysWait has ${bad.map((b) => `"${b}"`).join(", ")}; it takes ${WAIT_KINDS.join(", ")}.`);
    out.alwaysWait = list;
  }
  if (r.allowedCommands !== undefined) {
    if (!Array.isArray(r.allowedCommands)) throw new PolicyError(`${where}: allowedCommands must be a list.`);
    out.allowedCommands = r.allowedCommands.map((c: unknown, i: number) => {
      const x = c as Record<string, unknown>;
      const at = `${where}: allowedCommands[${i}]`;
      if (!x || typeof x.name !== "string" || !/^[a-z0-9][a-z0-9-]{0,40}$/.test(x.name)) throw new PolicyError(`${at}: name must be lowercase letters, digits and dashes.`);
      if (typeof x.program !== "string" || !(x.program.startsWith("/") || /^[A-Za-z]:\\/.test(x.program))) throw new PolicyError(`${at}: program must be an absolute path. Commands never run through a shell.`);
      const args = x.args === undefined ? [] : strings(x.args, `${at}: args`);
      const cmd: AllowedCommand = { name: x.name, program: x.program, args };
      if (x.extraArgs !== undefined) {
        const e = x.extraArgs as Record<string, unknown>;
        if (typeof e?.allowed !== "boolean" || typeof e.pattern !== "string") throw new PolicyError(`${at}: extraArgs needs allowed (true or false) and pattern.`);
        try { new RegExp(e.pattern); } catch { throw new PolicyError(`${at}: extraArgs.pattern is not a valid pattern.`); }
        cmd.extraArgs = { allowed: e.allowed, pattern: e.pattern, max: typeof e.max === "number" ? e.max : 4 };
      }
      if (typeof x.description === "string") cmd.description = x.description;
      if (typeof x.timeoutSeconds === "number") cmd.timeoutSeconds = Math.min(Math.max(x.timeoutSeconds, 1), 120);
      return cmd;
    });
  }
  if (r.activity !== undefined) {
    const a = r.activity as Record<string, unknown>;
    if (!a || typeof a !== "object") throw new PolicyError(`${where}: activity must be an object.`);
    out.activity = {};
    if (a.enabled !== undefined) out.activity.enabled = a.enabled === true;
    if (a.sites !== undefined) out.activity.sites = a.sites === true;
    if (typeof a.idleAfterSeconds === "number") out.activity.idleAfterSeconds = Math.min(Math.max(a.idleAfterSeconds, 30), 3600);
    if (a.excludeApps !== undefined) out.activity.excludeApps = strings(a.excludeApps, `${where}: activity.excludeApps`);
  }
  return out;
}

const lc = (xs: string[]) => xs.map((x) => x.toLowerCase());
const intersect = (a: string[] | null, b: string[] | null): string[] | null => {
  if (a === null) return b;
  if (b === null) return a;
  const set = new Set(lc(b));
  return a.filter((x) => set.has(x.toLowerCase()));
};
const union = <T extends string>(a: T[], b: T[]): T[] => {
  const seen = new Set(a.map((x) => x.toLowerCase()));
  return [...a, ...b.filter((x) => !seen.has(x.toLowerCase()))];
};

/** Lay one file over the policy so far. A managed file only tightens. */
export function apply(base: Policy, raw: RawPolicy, source: string, managed: boolean): Policy {
  const p: Policy = structuredClone(base);
  if (raw.allowedApps !== undefined) p.allowedApps = managed ? intersect(p.allowedApps, raw.allowedApps) : raw.allowedApps;
  if (raw.allowedProviders !== undefined) p.allowedProviders = managed ? intersect(p.allowedProviders, raw.allowedProviders) : raw.allowedProviders;
  if (raw.hiddenApps) p.hiddenApps = union(p.hiddenApps, raw.hiddenApps);
  if (raw.waitWords) p.waitWords = union(p.waitWords, raw.waitWords);
  if (raw.alwaysWait) p.alwaysWait = union(p.alwaysWait, raw.alwaysWait as WaitKind[]);
  if (raw.allowedCommands) p.allowedCommands = raw.allowedCommands;
  if (raw.activity) {
    const a = raw.activity;
    if (a.enabled !== undefined) p.activity.enabled = managed ? p.activity.enabled && a.enabled : a.enabled;
    if (a.sites !== undefined) p.activity.sites = managed ? p.activity.sites && a.sites : a.sites;
    if (a.idleAfterSeconds !== undefined) p.activity.idleAfterSeconds = a.idleAfterSeconds;
    if (a.excludeApps) p.activity.excludeApps = union(p.activity.excludeApps, a.excludeApps);
  }
  // Whatever a file says, these always wait.
  p.alwaysWait = union(p.alwaysWait, [...ALWAYS_WAIT]);
  p.sources = [...p.sources, source];
  return p;
}

function readFile(path: string): RawPolicy | null {
  if (!existsSync(path)) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(readFileSync(path, "utf8")); } catch (e) { throw new PolicyError(`${path}: not valid JSON (${(e as Error).message}).`); }
  return validate(parsed, path);
}

/**
 * The policy in force: the defaults, then the person's file, then the managed file. With a managed file that is
 * locked, the person's file is not read.
 */
export function loadPolicy(env: Record<string, string | undefined> = process.env): Policy {
  const managedPath = managedPolicyPath(env);
  const userPath = join(dataDir(env), "policy.json");
  const managed = readFile(managedPath);
  let p = defaultPolicy();
  if (!managed?.locked) {
    const user = readFile(userPath);
    if (user) p = apply(p, user, userPath, false);
  }
  if (managed) p = apply(p, managed, `${managedPath} (managed)`, true);
  return p;
}

export const appIn = (app: string | null | undefined, list: readonly string[]) => !!app && list.some((a) => a.toLowerCase() === app.toLowerCase());
