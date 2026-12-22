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

export function browserStep(c: Command, host: string, app: string): Command | null {
  const target = c.op === "open" ? c.app : c.op === "type" && (!c.app || c.app === app) ? c.text : "";
  if (homepage(target) !== host) return null;
  return { op: "open", app, homepage: host };
}
