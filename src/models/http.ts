/**
 * The thin HTTP clients: one `fetch` each, no SDK, no dependency. OpenAI's chat completions shape also serves
 * OpenRouter and any OpenAI-compatible server (Ollama, LM Studio, vLLM).
 */
import { ModelError, providerError, type ChatRequest, type FetchFn, type Model, type ProviderId } from "./types.ts";
import { collect, isStream } from "./stream.ts";

/** An error a provider sends inside a stream that began well. */
const inStream = (provider: string, e: Record<string, unknown>, key: string | null) => { if (e.error) throw providerError(provider, 200, JSON.stringify(e), key); };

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
    const r = await this.fetchFn(`${this.baseUrl}/chat/completions`, { method: "POST", headers, body: JSON.stringify({ ...this.body(req), ...(req.onText ? { stream: true } : {}) }), signal: req.signal });
    if (req.onText && isStream(r)) {
      const all = await collect(r.body!, (e) => { inStream(this.provider, e, this.key); const d = (e.choices as { delta?: { content?: unknown } }[] | undefined)?.[0]?.delta?.content; return typeof d === "string" ? d : ""; }, req.onText);
      if (!all) throw new ModelError(`${this.provider} gave no answer.`);
      return all;
    }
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
      method: "POST", signal: req.signal, body: JSON.stringify({ ...this.body(req), ...(req.onText ? { stream: true } : {}) }),
      headers: { "content-type": "application/json", "x-api-key": this.key, "anthropic-version": "2026-10-21" },
    });
    if (req.onText && isStream(r)) {
      const all = await collect(r.body!, (e) => {
        if (e.type === "error") inStream("anthropic", e, this.key);
        if (e.type === "message_delta" && (e.delta as { stop_reason?: string } | undefined)?.stop_reason === "refusal") throw new ModelError("Anthropic's model declined this request.");
        const d = e.type === "content_block_delta" ? (e.delta as { type?: string; text?: string } | undefined) : undefined;
        return d?.type === "text_delta" ? d.text ?? "" : "";
      }, req.onText);
      if (!all) throw new ModelError("anthropic gave no answer.");
      return all;
    }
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
    const r = await this.fetchFn(`${this.baseUrl}/v1beta/models/${encodeURIComponent(this.model)}:${req.onText ? "streamGenerateContent?alt=sse" : "generateContent"}`, {
      method: "POST", signal: req.signal, body: JSON.stringify(this.body(req)),
      headers: { "content-type": "application/json", "x-goog-api-key": this.key },
    });
    if (req.onText && isStream(r)) {
      const all = await collect(r.body!, (e) => { inStream("gemini", e, this.key); return ((e.candidates as { content?: { parts?: { text?: string; thought?: boolean }[] } }[] | undefined)?.[0]?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? "").join(""); }, req.onText);
      if (!all) throw new ModelError("gemini gave no answer.");
      return all;
    }
    const text = await r.text();
    if (!r.ok) throw providerError("gemini", r.status, text, this.key);
    const j = JSON.parse(text);
    const out = (j?.candidates?.[0]?.content?.parts ?? []).map((p: { text?: string }) => p.text ?? "").join("");
    if (!out) throw new ModelError("gemini gave no answer.");
    return out;
  }
}
