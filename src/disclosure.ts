/**
 * Before first use, Jarvis says plainly what goes to which provider. The person reads it once per provider and host,
 * and it is recorded in config with the time. Nothing goes to Ferrata Labs, ever.
 */
import type { Config } from "./config.ts";
import { PROVIDER_NAMES } from "./models/index.ts";
import type { ProviderId } from "./models/types.ts";

export function hostFor(provider: ProviderId, config: Config): string | null {
  if (provider === "demo") return null;
  if (provider === "codex") return "chatgpt.com (through Codex)";
  const defaults: Record<string, string> = { openai: "https://api.openai.com/v1", anthropic: "https://api.anthropic.com", gemini: "https://generativelanguage.googleapis.com", openrouter: "https://openrouter.ai/api/v1", compatible: "http://127.0.0.1:11434/v1" };
  const url = config.models[provider].baseUrl ?? defaults[provider]!;
  try { return new URL(url).host; } catch { return url; }
}

export const disclosureKey = (provider: ProviderId, config: Config) => `${provider}|${hostFor(provider, config) ?? "local"}`;

export function isLocalHost(host: string | null): boolean {
  if (!host) return true;
  return /^(127\.\d+\.\d+\.\d+|localhost|\[::1\])(:\d+)?$/.test(host);
}

/** The disclosure, in plain words, as lines. */
export function disclosure(provider: ProviderId, config: Config): string[] {
  const host = hostFor(provider, config);
  const name = PROVIDER_NAMES[provider];
  if (provider === "codex") {
    return [
      "You chose to sign in with ChatGPT. Jarvis runs the Codex CLI from OpenAI, which uses your own ChatGPT sign-in. When you give Jarvis a task, it sends to OpenAI, through Codex:",
      "  - your task and up to 12 recent menu-bar requests, clarifications, corrections and results for this provider and model;",
      "  - a picture of your main screen, with every hidden application and every private or incognito browser window left out;",
      "  - the name of the application in front, and the buttons, fields and labels in its window (from accessibility). A password field's contents are never read;",
      "  - what Jarvis did so far in this task, and what you answered when it asked.",
      "It never sends: a picture while a password field has the keyboard, or while a private window is in front; your clipboard; your activity record.",
      "Codex keeps its own sign-in; Jarvis never reads, copies or stores it. Each request runs with no saved Codex session, in an empty folder, in Codex's read-only sandbox.",
      "What OpenAI does with it is set by your ChatGPT plan's terms. Check whether they keep it or train on it.",
      "Your activity record stays on this computer and is never sent to any model or to Ferrata Labs. Jarvis makes no network call to Ferrata Labs.",
    ];
  }
  if (provider === "demo") {
    return [
      "You chose the Demo model. Nothing leaves this computer: the demo model is a few rules inside Jarvis, with no network.",
      "It understands simple steps only (open, type, press, click, scroll, point, run, wait).",
    ];
  }
  const where = isLocalHost(host) ? `a server on this computer (${host})` : `${name} at ${host}`;
  return [
    `When you give Jarvis a task, it sends to ${where}:`,
    "  - your task and up to 12 recent menu-bar requests, clarifications, corrections and results for this provider and model;",
    "  - a picture of your main screen, with every hidden application and every private or incognito browser window left out;",
    "  - the name of the application in front, and the buttons, fields and labels in its window (from accessibility). A password field's contents are never read;",
    "  - what Jarvis did so far in this task, and what you answered when it asked.",
    "It never sends: a picture while a password field has the keyboard, or while a private window is in front; your clipboard; your activity record; your API key to anyone but this provider.",
    isLocalHost(host)
      ? "This server is on your computer, so nothing goes over the network, unless that server itself sends it on."
      : `What ${name} does with it is set by your account's terms with ${name}. Check whether they keep it or train on it.`,
    "Your activity record stays on this computer and is never sent to any model or to Ferrata Labs. Jarvis makes no network call to Ferrata Labs.",
  ];
}

/** The same, in three or four plain lines, for setup's "What Jarvis sends" step. */
export function shortDisclosure(choice: "chatgpt" | "claude" | "other", provider: ProviderId, config: Config): string[] {
  const never = "Hidden apps, private browser windows and password fields are never included.";
  const local = "Your activity record stays on this Mac and goes to no one, Ferrata Labs included.";
  if (choice === "chatgpt") return ["When you ask Jarvis for something, your request, a picture of your screen and the buttons and labels on it go to OpenAI, through your ChatGPT account.", never, "Jarvis never sees your ChatGPT password or sign-in.", local];
  if (choice === "claude") return ["When Claude uses Jarvis, a picture of your screen and the buttons and labels on it go to Anthropic, through your Claude app.", never, "Jarvis asks you before anything that sends, deletes, pays, submits, posts or approves, whoever asked for it.", local];
  if (provider === "demo") return ["Nothing leaves this Mac: the demo runs inside Jarvis and needs no AI.", "It understands only simple steps, such as: open TextEdit, then type hello.", local];
  if (provider === "compatible") return [`Your request and a picture of your screen go to the AI program on ${isLocalHost(hostFor("compatible", config)) ? "this Mac" : hostFor("compatible", config)}.`, never, "Nothing goes over the network unless that program sends it on.", local];
  return [`Your request, a picture of your screen and the buttons and labels on it go to ${PROVIDER_NAMES[provider]}, using your key, under your account's terms with them.`, never, "Your key is kept in the macOS keychain.", local];
}

export function hasAccepted(provider: ProviderId, config: Config): boolean {
  return provider === "demo" || !!config.disclosures[disclosureKey(provider, config)];
}
