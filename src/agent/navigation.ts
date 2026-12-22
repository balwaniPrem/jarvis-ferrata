import type { Command } from "./commands.ts";
import type { Front } from "../platform/types.ts";

export const browsers = new Map([
  ["Safari", "com.apple.Safari"], ["Google Chrome", "com.google.Chrome"],
  ["Microsoft Edge", "com.microsoft.edgemac"], ["Brave Browser", "com.brave.Browser"],
]);

// Only a standalone, user-named HTTPS homepage. No paths, credentials, queries or custom schemes.
export function homepage(value: string): string | null {
  const host = value.toLowerCase().trim().replace(/^https:\/\//, "").replace(/\/$/, "");
  if (host.length > 253 || !/^[a-z]{2,63}$/.test(host.split(".").at(-1)!) || !host.includes(".")) return null;
  if (host.split(".").some(s => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s))) return null;
  return host;
}

export function destination(task: string, front?: Front | null): string | null {
  if (!front || !browsers.has(front.app) || front.privateWindow) return null;
  if (front.bundleId && front.bundleId !== browsers.get(front.app)) return null;
  const match = /^(?:jarvis[, ]+)?(?:please )?(?:go to|open|visit|navigate to|take me to) (?:the )?(?:website )?(\S+?)[.!]?$/i.exec(task.trim());
  return match ? homepage(match[1]!) : null;
}

/** The person asked to see an application and nothing more ("OK, open Finder"): it comes to the front, as they expect. */
export function askedToSee(task: string, app: string): boolean {
  const m = /^\W*(?:(?:ok(?:ay)?|hey|jarvis|please|can you|could you|would you)[, ]+)*(?:open|show|launch|switch to|bring up|go to)\s+(?:me\s+)?(?:the\s+|my\s+)?(.{1,60}?)(?:\s+app)?(?:\s+(?:for me|please|now))*[.!?]*$/i.exec(task.trim());
  if (!m || /[,;]|\b(and|then)\b/i.test(m[1]!)) return false;
  const n = (x: string) => x.toLowerCase().replace(/[^a-z0-9]/g, "");
  return n(m[1]!) === n(app) || n(app).includes(n(m[1]!)) || n(m[1]!).includes(n(app)) || distance(n(m[1]!), n(app)) <= 2;
}

/** Edits between two short names: speech recognition writes "Tex edit" for TextEdit. */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1]! + 1, row[j]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length]!;
}

export function browserStep(c: Command, host: string, app: string): Command | null {
  const target = c.op === "open" ? c.app : c.op === "type" && (!c.app || c.app === app) ? c.text : "";
  if (homepage(target) !== host) return null;
  return { op: "open", app, homepage: host };
}
