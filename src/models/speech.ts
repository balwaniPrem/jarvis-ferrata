/**
 * Speech to text for push to talk. Through the chosen provider (OpenAI's transcriptions, Gemini) or a local
 * Whisper-compatible server (`/v1/audio/transcriptions`, as whisper.cpp's server and faster-whisper servers offer).
 * Typing always works without it. The audio file is read, sent, and deleted by the caller.
 */
import type { Config } from "../config.ts";
import type { Secrets } from "../secrets.ts";
import { ModelError, providerError, type FetchFn } from "./types.ts";

const realFetch: FetchFn = (url, init) => fetch(url, init as RequestInit);

export async function transcribe(audio: Buffer, mime: string, config: Config, secrets: Secrets, fetchFn: FetchFn = realFetch): Promise<string> {
  const s = config.speech;
  if (s.provider === "none") throw new ModelError("Voice is off. Turn it on in Settings, or type your request.");
  if (s.provider === "macos") throw new ModelError("This Mac's own speech recognition runs in the menu bar app, not here.");
  if (s.provider === "demo") return "open TextEdit";
  if (s.provider === "openai" || s.provider === "compatible") {
    const base = (s.baseUrl ?? (s.provider === "openai" ? "https://api.openai.com/v1" : "http://127.0.0.1:8080/v1")).replace(/\/+$/, "");
    const key = await secrets.get(s.provider);
    if (s.provider === "openai" && !key) throw new ModelError("No OpenAI API key is set. Run: jarvis model key openai");
    const form = new FormData();
    form.append("model", s.model);
    form.append("file", new Blob([new Uint8Array(audio)], { type: mime }), mime.includes("wav") ? "voice.wav" : "voice.m4a");
    const headers: Record<string, string> = {};
    if (key) headers.authorization = `Bearer ${key}`;
    const r = await fetchFn(`${base}/audio/transcriptions`, { method: "POST", headers, body: form });
    const text = await r.text();
    if (!r.ok) throw providerError(s.provider, r.status, text, key);
    try { return String(JSON.parse(text).text ?? "").trim(); } catch { return text.trim(); }
  }
  // Gemini reads the audio inline and is asked for the words only.
  const key = await secrets.get("gemini");
  if (!key) throw new ModelError("No Gemini API key is set. Run: jarvis model key gemini");
  const base = (config.models.gemini.baseUrl ?? "https://generativelanguage.googleapis.com").replace(/\/+$/, "");
  const r = await fetchFn(`${base}/v1beta/models/${encodeURIComponent(s.model)}:generateContent`, {
    method: "POST", headers: { "content-type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "Write down exactly what is said in this recording, and nothing else." }, { inline_data: { mime_type: mime, data: audio.toString("base64") } }] }] }),
  });
  const text = await r.text();
  if (!r.ok) throw providerError("gemini", r.status, text, key);
  return (JSON.parse(text)?.candidates?.[0]?.content?.parts ?? []).map((p: { text?: string }) => p.text ?? "").join("").trim();
}
