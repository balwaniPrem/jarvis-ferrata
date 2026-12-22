/**
 * The voice Jarvis speaks with. By default it is one of the Mac's own, spoken by the menu bar app, and nothing leaves the
 * computer. A person can choose a provider's voice instead: the words of each reply then go to that provider, with the
 * person's own key, and the sound streams back.
 *
 * It is pluggable: any server that speaks OpenAI's `/audio/speech` works as the custom voice (a text-to-speech server on
 * this computer, or a licensed voice of the person's own). Only use a voice you have the right to use.
 */
import type { Config } from "../config.ts";
import type { Policy } from "../policy.ts";
import type { Secrets } from "../secrets.ts";
import { ModelError, providerError, type FetchFn } from "../models/types.ts";

const realFetch: FetchFn = (url, init) => fetch(url, init as RequestInit);

export interface SpokenVoice {
  readonly id: string;
  /** 24 kHz 16-bit mono PCM, piece by piece. */
  speak(text: string, onAudio: (pcm: Buffer) => void, signal: AbortSignal): Promise<void>;
}

/** Provider voices offered in the menu, by the provider's own names for them. */
const OPENAI_VOICES = ["ballad", "fable", "cedar", "marin", "sage", "onyx", "nova", "ash"];
export const VOICE_ID = /^(openai:[a-z]{2,20}|custom)$/;

export class SpeechServer implements SpokenVoice {
  readonly id: string;
  private readonly o: { id: string; provider: "openai" | "compatible"; baseUrl: string; model: string; voice: string; key: string | null; instructions?: string; fetchFn?: FetchFn };
  constructor(o: SpeechServer["o"]) { this.o = o; this.id = o.id; }
  body(text: string) {
    return { model: this.o.model, voice: this.o.voice, input: text.slice(0, 4000), response_format: "pcm", ...(this.o.instructions ? { instructions: this.o.instructions } : {}) };
  }
  async speak(text: string, onAudio: (pcm: Buffer) => void, signal: AbortSignal): Promise<void> {
    const r = await (this.o.fetchFn ?? realFetch)(`${this.o.baseUrl.replace(/\/+$/, "")}/audio/speech`, {
      method: "POST", signal, body: JSON.stringify(this.body(text)),
      headers: { "content-type": "application/json", ...(this.o.key ? { authorization: `Bearer ${this.o.key}` } : {}) },
    });
    if (!r.ok) throw providerError(this.o.provider, r.status, await r.text(), this.o.key);
    if (!r.body) throw new ModelError("The voice gave no sound.");
    for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) { if (signal.aborted) return; if (chunk.length) onAudio(Buffer.from(chunk)); }
  }
}

/** The voices a person can choose besides the Mac's own: OpenAI's when they have saved a key, and their custom one. */
export function voiceOptions(config: Config, policy: Policy, hasOpenAIKey: boolean): { id: string; label: string }[] {
  const may = (p: string) => !policy.allowedProviders || policy.allowedProviders.includes(p);
  return [
    ...(hasOpenAIKey && may("openai") ? OPENAI_VOICES.map((v) => ({ id: `openai:${v}`, label: `OpenAI: ${v[0]!.toUpperCase()}${v.slice(1)} (replies go to OpenAI)` })) : []),
    ...(config.customVoice && may("compatible") ? [{ id: "custom", label: `Custom: ${config.customVoice.voice} at ${new URL(config.customVoice.baseUrl).host}` }] : []),
  ];
}

/** The chosen provider voice, or null for the Mac's own. Throws, in plain words, when the choice cannot be used. */
export async function chosenVoice(config: Config, policy: Policy, secrets: Secrets, fetchFn?: FetchFn): Promise<SpokenVoice | null> {
  const id = config.voiceOut ?? "";
  if (!id) return null;
  const provider = id === "custom" ? "compatible" : "openai";
  if (policy.allowedProviders && !policy.allowedProviders.includes(provider)) throw new ModelError("Your policy does not allow that voice's provider.");
  if (id === "custom") {
    const c = config.customVoice;
    if (!c) throw new ModelError("No custom voice is set. Run: jarvis voice custom <address> <voice>");
    return new SpeechServer({ id, provider, baseUrl: c.baseUrl, model: c.model, voice: c.voice, key: await secrets.get("compatible").catch(() => null), fetchFn });
  }
  const key = await secrets.get("openai").catch(() => null);
  if (!key) throw new ModelError("OpenAI's voices need your OpenAI key. Run: jarvis model key openai");
  return new SpeechServer({ id, provider, baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini-tts", voice: id.slice(7), key, instructions: "Speak in British English: calm, clear and brief.", fetchFn });
}

export type Out = (m: Record<string, unknown>) => void;

/** Speaks a reply piece by piece, in order. A provider that fails is replaced by the Mac's own voice for that piece. */
export class Speaker {
  private chain: Promise<void> = Promise.resolve();
  private stopper = new AbortController();
  private pending = 0;
  private readonly out: Out;
  private readonly pick: () => Promise<SpokenVoice | null>;
  private readonly problem: (m: string) => void;
  constructor(out: Out, pick: () => Promise<SpokenVoice | null>, problem: (m: string) => void) { this.out = out; this.pick = pick; this.problem = problem; }

  say(text: string) {
    const t = text.trim();
    if (!t) return;
    const signal = this.stopper.signal;
    this.pending++;
    this.chain = this.chain.then(async () => {
      if (signal.aborted) return;
      let voice: SpokenVoice | null = null;
      let heard = false;
      try {
        voice = await this.pick();
        if (signal.aborted) return;
        if (!voice) { this.out({ t: "speak", text: t }); return; }
        await voice.speak(t, (pcm) => { if (signal.aborted) return; this.out({ t: "speak-audio", ...(heard ? {} : { text: t }), data: pcm.toString("base64") }); heard = true; }, signal);
      } catch (e) {
        if (signal.aborted) return;
        this.problem(`${(e as Error).message} Using the Mac's own voice.`);
        if (!heard) this.out({ t: "speak", text: t });
      }
    }).finally(() => {
      this.pending--;
      if (this.pending <= 0 && !signal.aborted) this.out({ t: "speak-audio", last: true });
    });
  }
  /** The person stopped it, or talked over it. */
  stop() { this.stopper.abort(); this.stopper = new AbortController(); this.pending = 0; }
}
