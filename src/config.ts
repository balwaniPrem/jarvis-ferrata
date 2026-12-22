/**
 * The person's settings, in <data dir>/config.json: which provider and model, speech, the hotkey, the dashboard's
 * port, and which disclosures they have read. No key is ever here (secrets.ts).
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir, ensureDir } from "./paths.ts";
import type { ProviderId } from "./models/types.ts";

export type ProviderSettings = { model: string; baseUrl?: string };
export type Config = {
  provider: ProviderId;
  models: Record<Exclude<ProviderId, "demo">, ProviderSettings>;
  /** "macos": this Mac's own on-device speech recognition, done by the menu bar app; nothing leaves the Mac. */
  speech: { provider: "macos" | "openai" | "gemini" | "compatible" | "demo" | "none"; model: string; baseUrl?: string };
  /** Listen for "Jarvis", on the device only. On unless turned off. */
  wakeWord?: boolean;
  /** The person has been told that Jarvis listens for its name. */
  wakeNoticeShown?: boolean;
  /** The voice replies are spoken with: empty for the Mac's own, "openai:<voice>", or "custom". */
  voiceOut?: string;
  /** A server of the person's own that speaks OpenAI's /audio/speech. */
  customVoice?: { baseUrl: string; model: string; voice: string };
  /** The activity panel stays up after a task. */
  panelPinned?: boolean;
  /** Push to talk, held down. */
  hotkey: string;
  dashboardPort: number;
  maxSteps: number;
  /** The disclosures read and accepted, by provider and host, with when. */
  disclosures: Record<string, string>;
  onboarded: boolean;
  providerReviewed?: boolean;
  watchActivity: boolean;
  /** The mode the menu bar app runs tasks in. Dry run until the person picks another. */
  trayMode?: "dry" | "drive" | "guide";
  /** The setup step the person was on (1 to 4), so closing the window does not lose it. */
  setupStep?: number;
  /** What they chose in setup's first step. */
  setupChoice?: "chatgpt" | "claude" | "other";
  /** Keep a Dock icon even when setup is done. */
  showInDock?: boolean;
  /** How many times setup restarted Jarvis to apply a permission (shows the fix when it is still off). */
  permRestarts?: number;
  /** The island at the top of the screen. Shown unless "off". */
  indicator?: "auto" | "on" | "off";
};

/** Defaults. Model ids are configuration and change with the providers; these name current models. */
export function defaultConfig(): Config {
  return {
    provider: "demo",
    models: {
      /** Empty: Codex uses the model set in its own configuration. */
      codex: { model: "" },
      anthropic: { model: "claude-opus-5-5" },
      openai: { model: "gpt-5" },
      gemini: { model: "gemini-2.5-pro" },
      openrouter: { model: "anthropic/claude-opus-5-5", baseUrl: "https://openrouter.ai/api/v1" },
      compatible: { model: "llama3.2-vision", baseUrl: "http://127.0.0.1:11434/v1" },
    },
    speech: { provider: process.platform === "darwin" ? "macos" : "none", model: "whisper-1" },
    hotkey: "ctrl+alt+space",
    dashboardPort: 4747,
    maxSteps: 15,
    disclosures: {},
    onboarded: false,
    watchActivity: true,
  };
}

export const configPath = (env = process.env) => join(dataDir(env), "config.json");

export function loadConfig(env = process.env): Config {
  const base = defaultConfig();
  const p = configPath(env);
  if (!existsSync(p)) return base;
  try {
    const j = JSON.parse(readFileSync(p, "utf8"));
    return { ...base, ...j, models: { ...base.models, ...(j.models ?? {}) }, speech: { ...base.speech, ...(j.speech ?? {}) }, disclosures: { ...(j.disclosures ?? {}) } };
  } catch {
    return base;
  }
}

export function saveConfig(c: Config, env = process.env) {
  ensureDir(dataDir(env));
  const p = configPath(env);
  writeFileSync(`${p}.tmp`, JSON.stringify(c, null, 2) + "\n", { mode: 0o600 });
  renameSync(`${p}.tmp`, p);
}
