/** What every model client takes and gives. One request: a system prompt, messages with text and pictures. */
export type Part = { type: "text"; text: string } | { type: "image"; mime: string; data: string };
export type Message = { role: "user" | "assistant"; parts: Part[] };
export type ChatRequest = { system: string; messages: Message[]; maxTokens?: number; signal?: AbortSignal;
  /** The answer as it is written, piece by piece, where the provider streams. The whole answer still comes back at the end. */
  onText?: (piece: string) => void };

export type ProviderId = "codex" | "compatible" | "openai" | "anthropic" | "gemini" | "openrouter" | "demo";
/** In the order setup offers them: an account sign-in first, then a local model, then API keys, then the demo. */
export const PROVIDERS: readonly ProviderId[] = ["codex", "compatible", "openai", "anthropic", "gemini", "openrouter", "demo"];

export interface Model {
  readonly provider: ProviderId;
  readonly model: string;
  /** The host the request goes to, or null when nothing leaves this computer. */
  readonly host: string | null;
  complete(req: ChatRequest): Promise<string>;
}

export type FetchFn = (url: string, init: { method: string; headers: Record<string, string>; body: string | FormData; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; text(): Promise<string>; body?: ReadableStream<Uint8Array> | null; headers?: { get(name: string): string | null } }>;

export class ModelError extends Error {}

/** A provider's error, short, with the key never in it. */
export function providerError(provider: string, status: number, body: string, secret: string | null): ModelError {
  let msg = body;
  try { const j = JSON.parse(body); msg = j?.error?.message ?? j?.message ?? j?.error ?? body; } catch { /* plain text */ }
  let text = String(typeof msg === "string" ? msg : JSON.stringify(msg)).replace(/\s+/g, " ").slice(0, 300);
  if (secret) text = text.split(secret).join("[key]");
  return new ModelError(`${provider} answered ${status}: ${text}`);
}
