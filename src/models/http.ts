/**
 * The thin HTTP clients: one `fetch` each, no SDK, no dependency. OpenAI's chat completions shape also serves
 * OpenRouter and any OpenAI-compatible server (Ollama, LM Studio, vLLM).
 */
import { ModelError, providerError, type ChatRequest, type FetchFn, type Model, type ProviderId } from "./types.ts";

const realFetch: FetchFn = (url, init) => fetch(url, init as RequestInit);
const hostOf = (url: string) => { try { return new URL(url).host; } catch { return url; } };

export class OpenAICompatible implements Model {
  readonly provider: ProviderId;
  readonly model: string;
  readonly host: string;
  private readonly baseUrl: string;
  private readonly key: string | null;
  private readonly fetchFn: FetchFn;
  constructor(o: { provider: ProviderId; model: string; baseUrl: string; key: string | null; fetchFn?: FetchFn }) {
    this.provider = o.provider; this.model = o.model; this.baseUrl = o.baseUrl.replace(/\/+$/, ""); this.key = o.key;
    this.fetchFn = o.fetchFn ?? realFetch; this.host = hostOf(this.baseUrl);
  }
  body(req: ChatRequest) {
    const messages: unknown[] = [{ role: "system", content: req.system }];
    for (const m of req.messages) {
      messages.push({ role: m.role, content: m.parts.map((p) => (p.type === "text" ? { type: "text", text: p.text } : { type: "image_url", image_url: { url: `data:${p.mime};base64,${p.data}` } })) });
    }
    const tokens = req.maxTokens ?? 2048;
    return { model: this.model, messages, ...(this.provider === "openai" ? { max_completion_tokens: tokens } : { max_tokens: tokens }) };
  }
  async complete(req: ChatRequest): Promise<string> {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (this.key) headers.authorization = `Bearer ${this.key}`;
    const r = await this.fetchFn(`${this.baseUrl}/chat/completions`, { method: "POST", headers, body: JSON.stringify(this.body(req)), signal: req.signal });
    const text = await r.text();
    if (!r.ok) throw providerError(this.provider, r.status, text, this.key);
    const j = JSON.parse(text);
    const c = j?.choices?.[0]?.message?.content;
    if (typeof c === "string") return c;
    if (Array.isArray(c)) return c.map((x: { text?: string }) => x?.text ?? "").join("");
    throw new ModelError(`${this.provider} gave no answer.`);
  }
}

export class Anthropic implements Model {
  readonly provider = "anthropic" as const;
  readonly model: string;
  readonly host: string;
  private readonly baseUrl: string;
  private readonly key: string | null;
  private readonly fetchFn: FetchFn;
  constructor(o: { model: string; key: string | null; baseUrl?: string; fetchFn?: FetchFn }) {
    this.model = o.model; this.key = o.key; this.baseUrl = (o.baseUrl ?? "https://api.anthropic.com").replace(/\/+$/, "");
    this.fetchFn = o.fetchFn ?? realFetch; this.host = hostOf(this.baseUrl);
  }
  body(req: ChatRequest) {
    return {
      model: this.model, max_tokens: req.maxTokens ?? 2048, system: req.system,
      messages: req.messages.map((m) => ({
        role: m.role,
        content: m.parts.map((p) => (p.type === "text" ? { type: "text", text: p.text } : { type: "image", source: { type: "base64", media_type: p.mime, data: p.data } })),
      })),
    };
  }
  async complete(req: ChatRequest): Promise<string> {
    if (!this.key) throw new ModelError("No Anthropic API key is set. Run: jarvis model key anthropic");
    const r = await this.fetchFn(`${this.baseUrl}/v1/messages`, {
      method: "POST", signal: req.signal, body: JSON.stringify(this.body(req)),
      headers: { "content-type": "application/json", "x-api-key": this.key, "anthropic-version": "2026-10-21" },
    });
    const text = await r.text();
    if (!r.ok) throw providerError("anthropic", r.status, text, this.key);
    const j = JSON.parse(text);
    if (j?.stop_reason === "refusal") throw new ModelError("Anthropic's model declined this request.");
    const out = (j?.content ?? []).filter((b: { type: string }) => b.type === "text").map((b: { text: string }) => b.text).join("");
    if (!out) throw new ModelError("anthropic gave no answer.");
    return out;
  }
}

export class Gemini implements Model {
  readonly provider = "gemini" as const;
  readonly model: string;
  readonly host: string;
  private readonly baseUrl: string;
  private readonly key: string | null;
  private readonly fetchFn: FetchFn;
  constructor(o: { model: string; key: string | null; baseUrl?: string; fetchFn?: FetchFn }) {
    this.model = o.model; this.key = o.key; this.baseUrl = (o.baseUrl ?? "https://generativelanguage.googleapis.com").replace(/\/+$/, "");
    this.fetchFn = o.fetchFn ?? realFetch; this.host = hostOf(this.baseUrl);
  }
  body(req: ChatRequest) {
    return {
      systemInstruction: { parts: [{ text: req.system }] },
      contents: req.messages.map((m) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: m.parts.map((p) => (p.type === "text" ? { text: p.text } : { inline_data: { mime_type: p.mime, data: p.data } })),
      })),
      generationConfig: { maxOutputTokens: req.maxTokens ?? 2048 },
    };
  }
  async complete(req: ChatRequest): Promise<string> {
    if (!this.key) throw new ModelError("No Gemini API key is set. Run: jarvis model key gemini");
    // The key goes in a header, never in the address, so it is not in any log of addresses.
    const r = await this.fetchFn(`${this.baseUrl}/v1beta/models/${encodeURIComponent(this.model)}:generateContent`, {
      method: "POST", signal: req.signal, body: JSON.stringify(this.body(req)),
      headers: { "content-type": "application/json", "x-goog-api-key": this.key },
    });
    const text = await r.text();
    if (!r.ok) throw providerError("gemini", r.status, text, this.key);
    const j = JSON.parse(text);
    const out = (j?.candidates?.[0]?.content?.parts ?? []).map((p: { text?: string }) => p.text ?? "").join("");
    if (!out) throw new ModelError("gemini gave no answer.");
    return out;
  }
}
