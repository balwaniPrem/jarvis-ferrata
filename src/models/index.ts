/** The model the person chose, built from config and the key in the system's store. */
import type { Config } from "../config.ts";
import type { Secrets } from "../secrets.ts";
import { Demo } from "./demo.ts";
import { Codex, NO_CODEX, SIGNED_OUT, codexStatus } from "./codex.ts";
import { Anthropic, Gemini, OpenAICompatible } from "./http.ts";
import { ModelError, type FetchFn, type Model, type ProviderId } from "./types.ts";

export const PROVIDER_NAMES: Record<ProviderId, string> = {
  codex: "ChatGPT, through Codex (your ChatGPT sign-in)",
  openai: "OpenAI", anthropic: "Anthropic", gemini: "Google Gemini", openrouter: "OpenRouter",
  compatible: "A local model (Ollama, LM Studio, vLLM or any OpenAI-compatible server)", demo: "Demo (no model, nothing sent)",
};

export const needsKey = (p: ProviderId) => p === "openai" || p === "anthropic" || p === "gemini" || p === "openrouter";

export async function buildModel(provider: ProviderId, config: Config, secrets: Secrets, opts: { model?: string; fetchFn?: FetchFn } = {}): Promise<Model> {
  if (provider === "demo") return new Demo();
  if (provider === "codex") {
    const st = await codexStatus();
    if (!st.installed || !st.path) throw new ModelError(NO_CODEX);
    if (!st.signedIn) throw new ModelError(SIGNED_OUT);
    return new Codex({ model: opts.model ?? config.models.codex.model, path: st.path });
  }
  const s = config.models[provider];
  const model = opts.model ?? s.model;
  const key = await secrets.get(provider);
  if (needsKey(provider) && !key) throw new ModelError(`No ${PROVIDER_NAMES[provider]} API key is set. Run: jarvis model key ${provider}`);
  switch (provider) {
    case "anthropic": return new Anthropic({ model, key, baseUrl: s.baseUrl, fetchFn: opts.fetchFn });
    case "gemini": return new Gemini({ model, key, baseUrl: s.baseUrl, fetchFn: opts.fetchFn });
    case "openai": return new OpenAICompatible({ provider, model, key, baseUrl: s.baseUrl ?? "https://api.openai.com/v1", fetchFn: opts.fetchFn });
    case "openrouter": return new OpenAICompatible({ provider, model, key, baseUrl: s.baseUrl ?? "https://openrouter.ai/api/v1", fetchFn: opts.fetchFn });
    case "compatible": return new OpenAICompatible({ provider, model, key, baseUrl: s.baseUrl ?? "http://127.0.0.1:11434/v1", fetchFn: opts.fetchFn });
  }
  throw new ModelError(`Unknown provider ${provider}.`);
}

/** "anthropic:claude-sonnet-5-5" or "anthropic" into a provider and an optional model id. */
export function parseModelSpec(spec: string): { provider: ProviderId; model?: string } {
  const i = spec.indexOf(":");
  const provider = (i < 0 ? spec : spec.slice(0, i)) as ProviderId;
  if (!["codex", "openai", "anthropic", "gemini", "openrouter", "compatible", "demo"].includes(provider)) throw new ModelError(`"${provider}" is not a provider. Choose codex, compatible, openai, anthropic, gemini, openrouter or demo.`);
  return i < 0 ? { provider } : { provider, model: spec.slice(i + 1) };
}
