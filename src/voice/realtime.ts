/**
 * Realtime voice, full duplex, for providers that offer it: OpenAI's Realtime API and Gemini's Live API, each over one
 * WebSocket with the person's own API key. Microphone audio streams in; spoken replies and tool calls stream out. The
 * person can talk over a reply: the provider notices (OpenAI `input_audio_buffer.speech_started`, Gemini
 * `serverContent.interrupted`) and Jarvis cuts the playback at once.
 *
 * The tools are Jarvis's own: `look` (what is on the screen) and `act` (one command line in Jarvis's command
 * language), plus `stop`. Every `act` goes through the same gate as everything else; the provider never acts directly.
 *
 * Event names and shapes are from the providers' documentation, read Dec 20 2026:
 *   OpenAI  wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1, Authorization: Bearer; session.update with
 *           session.type "realtime", audio.input/output.format {type: "audio/pcm", rate: 24000}, semantic_vad;
 *           input_audio_buffer.append; response.output_audio.delta; response.done (function_call items);
 *           conversation.item.create {type: "function_call_output"} then response.create; response.cancel.
 *   Gemini  wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.
 *           BidiGenerateContent?key=...; setup {model: "models/gemini-live-1", generationConfig.responseModalities
 *           ["AUDIO"], tools [{functionDeclarations}]}; setupComplete; realtimeInput.audio {data, mimeType
 *           "audio/pcm;rate=16000"}; serverContent.modelTurn.parts[].inlineData; serverContent.interrupted;
 *           toolCall.functionCalls; toolResponse.functionResponses. Output audio is 24 kHz 16-bit PCM.
 */
export type ToolCall = { id: string; name: string; args: Record<string, unknown> };

export type RealtimeEvents = {
  ready?: () => void;
  audio?: (pcm24k: Buffer) => void;
  /** The person started talking: stop playing the reply. */
  speechStarted?: () => void;
  toolCall?: (call: ToolCall) => void;
  transcript?: (role: "assistant" | "user", text: string) => void;
  turnDone?: () => void;
  error?: (message: string) => void;
  closed?: () => void;
};

export interface RealtimeVoice {
  readonly name: string;
  /** The microphone sample rate this provider takes. */
  readonly inputRate: number;
  connect(): Promise<void>;
  sendAudio(pcm16: Buffer): void;
  sendText(text: string): void;
  sendToolResult(call: ToolCall, result: string): void;
  cancel(): void;
  close(): void;
}

/** What a WebSocket implementation must offer (Node's global WebSocket does; tests hand in their own). */
export type SocketLike = {
  send(data: string): void;
  close(): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  binaryType?: string;
};
export type SocketFactory = (url: string, headers: Record<string, string>) => SocketLike;

/** Node's own WebSocket, with headers (Node's implementation accepts them in its options). */
export const nodeSocket: SocketFactory = (url, headers) => {
  const WS = (globalThis as unknown as { WebSocket: new (u: string, o?: unknown) => SocketLike }).WebSocket;
  const s = new WS(url, Object.keys(headers).length ? { headers } : undefined);
  s.binaryType = "arraybuffer";
  return s;
};

export const TOOL_DEFS = [
  { name: "look", description: "See an application's window now: its buttons, fields and labels, numbered. Name the application, or leave it out for the one in front.", parameters: { type: "object", properties: { app: { type: "string" } }, required: [] as string[] } },
  { name: "act", description: "Do one thing, as one Jarvis command line. In the background, to prefer: start \"App\", tap #N, fill #N \"text\", append #N \"text\", menu \"File > New\" in \"App\", app mail.draft {\"to\":\"...\",\"subject\":\"...\",\"body\":\"...\"}, app calendar.add {\"title\":\"...\",\"start\":\"2026-12-22T15:00\",\"end\":\"2026-12-22T15:30\"}. With the person's own mouse and keyboard, which asks them each time: click X Y, type \"text\", press cmd+s, scroll down 5. Consequential actions wait for the person's yes.", parameters: { type: "object", properties: { command: { type: "string", description: "One Jarvis command line." } }, required: ["command"] } },
  { name: "stop", description: "Stop the current work at once, when the person says stop.", parameters: { type: "object", properties: {}, required: [] as string[] } },
];

export const INSTRUCTIONS = "You are Jarvis, a voice assistant that works on the person's Mac. Speak briefly and plainly. To act, call `look` to see the screen, then `act` with one Jarvis command line, then look again. Some actions wait for the person's yes; that is expected. If the person says stop, call `stop`. Never type passwords or card numbers.";

const text = (data: unknown): string => typeof data === "string" ? data : Buffer.from(data as ArrayBuffer).toString("utf8");

export class OpenAIRealtime implements RealtimeVoice {
  readonly name = "OpenAI Realtime";
  readonly inputRate = 24000;
  private socket: SocketLike | null = null;
  private readonly o: { key: string; model?: string; voice?: string; events: RealtimeEvents; socket?: SocketFactory; url?: string };
  constructor(o: OpenAIRealtime["o"]) { this.o = o; }

  sessionUpdate() {
    return {
      type: "session.update",
      session: {
        type: "realtime",
        instructions: INSTRUCTIONS,
        output_modalities: ["audio"],
        audio: {
          input: { format: { type: "audio/pcm", rate: 24000 }, turn_detection: { type: "semantic_vad", interrupt_response: true, create_response: true } },
          output: { format: { type: "audio/pcm", rate: 24000 }, voice: this.o.voice ?? "marin" },
        },
        tools: TOOL_DEFS.map((t) => ({ type: "function", ...t })),
        tool_choice: "auto",
      },
    };
  }

  connect(): Promise<void> {
    const url = this.o.url ?? `wss://api.openai.com/v1/realtime?model=${encodeURIComponent(this.o.model ?? "gpt-realtime-2.1")}`;
    const s = (this.o.socket ?? nodeSocket)(url, { Authorization: `Bearer ${this.o.key}` });
    this.socket = s;
    return new Promise((resolve, reject) => {
      let ready = false;
      s.onerror = () => { if (!ready) reject(new Error("OpenAI Realtime could not be reached.")); else this.o.events.error?.("The OpenAI Realtime connection failed."); };
      s.onclose = () => this.o.events.closed?.();
      s.onmessage = (ev) => {
        let m: Record<string, unknown>;
        try { m = JSON.parse(text(ev.data)); } catch { return; }
        const type = String(m.type ?? "");
        if (type === "session.created") { s.send(JSON.stringify(this.sessionUpdate())); }
        else if (type === "session.updated" && !ready) { ready = true; this.o.events.ready?.(); resolve(); }
        else if (type === "response.output_audio.delta" && typeof m.delta === "string") this.o.events.audio?.(Buffer.from(m.delta, "base64"));
        else if (type === "input_audio_buffer.speech_started") this.o.events.speechStarted?.();
        else if (type === "response.output_audio_transcript.done" && typeof m.transcript === "string") this.o.events.transcript?.("assistant", m.transcript);
        else if (type === "response.done") {
          const out = ((m.response as { output?: unknown[] })?.output ?? []) as { type?: string; name?: string; call_id?: string; arguments?: string }[];
          const calls = out.filter((x) => x.type === "function_call");
          for (const c of calls) {
            let args: Record<string, unknown> = {};
            try { args = JSON.parse(c.arguments ?? "{}"); } catch { args = {}; }
            this.o.events.toolCall?.({ id: String(c.call_id), name: String(c.name), args });
          }
          if (!calls.length) this.o.events.turnDone?.();
        } else if (type === "error") {
          const msg = String((m.error as { message?: string })?.message ?? "error");
          if (!ready) reject(new Error(`OpenAI Realtime: ${msg}`)); else this.o.events.error?.(`OpenAI Realtime: ${msg}`);
        }
      };
    });
  }

  private sendJson(o: unknown) { this.socket?.send(JSON.stringify(o)); }
  sendAudio(pcm16: Buffer) { this.sendJson({ type: "input_audio_buffer.append", audio: pcm16.toString("base64") }); }
  sendText(t: string) {
    this.sendJson({ type: "conversation.item.create", item: { type: "message", role: "user", content: [{ type: "input_text", text: t }] } });
    this.sendJson({ type: "response.create" });
  }
  sendToolResult(call: ToolCall, result: string) {
    this.sendJson({ type: "conversation.item.create", item: { type: "function_call_output", call_id: call.id, output: JSON.stringify({ result }) } });
    this.sendJson({ type: "response.create" });
  }
  cancel() { this.sendJson({ type: "response.cancel" }); }
  close() { this.socket?.close(); this.socket = null; }
}

export class GeminiLive implements RealtimeVoice {
  readonly name = "Gemini Live";
  readonly inputRate = 16000;
  private socket: SocketLike | null = null;
  private readonly o: { key: string; model?: string; events: RealtimeEvents; socket?: SocketFactory; url?: string };
  constructor(o: GeminiLive["o"]) { this.o = o; }

  setup() {
    return {
      setup: {
        model: `models/${this.o.model ?? "gemini-live-1"}`,
        generationConfig: { responseModalities: ["AUDIO"] },
        systemInstruction: { parts: [{ text: INSTRUCTIONS }] },
        tools: [{ functionDeclarations: TOOL_DEFS }],
        outputAudioTranscription: {},
      },
    };
  }

  connect(): Promise<void> {
    // The key goes where Google's documentation puts it, in the address; it is never logged.
    const url = this.o.url ?? `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(this.o.key)}`;
    const s = (this.o.socket ?? nodeSocket)(url, {});
    this.socket = s;
    return new Promise((resolve, reject) => {
      let ready = false;
      s.onopen = () => s.send(JSON.stringify(this.setup()));
      s.onerror = () => { if (!ready) reject(new Error("Gemini Live could not be reached.")); else this.o.events.error?.("The Gemini Live connection failed."); };
      s.onclose = () => this.o.events.closed?.();
      s.onmessage = (ev) => {
        let m: Record<string, unknown>;
        try { m = JSON.parse(text(ev.data)); } catch { return; }
        if (m.setupComplete !== undefined && !ready) { ready = true; this.o.events.ready?.(); resolve(); return; }
        const sc = m.serverContent as { modelTurn?: { parts?: { inlineData?: { data?: string } }[] }; interrupted?: boolean; turnComplete?: boolean; outputTranscription?: { text?: string } } | undefined;
        if (sc) {
          if (sc.interrupted) this.o.events.speechStarted?.();
          for (const p of sc.modelTurn?.parts ?? []) if (p.inlineData?.data) this.o.events.audio?.(Buffer.from(p.inlineData.data, "base64"));
          if (sc.outputTranscription?.text) this.o.events.transcript?.("assistant", sc.outputTranscription.text);
          if (sc.turnComplete) this.o.events.turnDone?.();
        }
        const tc = m.toolCall as { functionCalls?: { id?: string; name?: string; args?: Record<string, unknown> }[] } | undefined;
        for (const f of tc?.functionCalls ?? []) this.o.events.toolCall?.({ id: String(f.id), name: String(f.name), args: f.args ?? {} });
      };
    });
  }

  private sendJson(o: unknown) { this.socket?.send(JSON.stringify(o)); }
  sendAudio(pcm16: Buffer) { this.sendJson({ realtimeInput: { audio: { data: pcm16.toString("base64"), mimeType: "audio/pcm;rate=16000" } } }); }
  sendText(t: string) { this.sendJson({ realtimeInput: { text: t } }); }
  sendToolResult(call: ToolCall, result: string) { this.sendJson({ toolResponse: { functionResponses: [{ id: call.id, name: call.name, response: { result } }] } }); }
  /** Gemini stops its own reply when the person talks; nothing to send. */
  cancel() {}
  close() { this.socket?.close(); this.socket = null; }
}

/** Which voice is in use, in plain words, for setup and the panel. */
export function voiceLabel(o: { provider: string; hasOpenAIKey: boolean; hasGeminiKey: boolean; choice?: string; speech: string }): { engine: "openai" | "gemini" | "mac" | "none"; label: string } {
  if (o.provider === "openai" && o.hasOpenAIKey) return { engine: "openai", label: "Voice and actions: OpenAI Realtime" };
  if (o.provider === "gemini" && o.hasGeminiKey) return { engine: "gemini", label: "Voice and actions: Gemini Live" };
  if (o.speech === "none") return { engine: "none", label: "Voice is off. Type your requests." };
  const who = o.provider === "codex" ? "ChatGPT" : o.provider === "anthropic" ? "Claude" : o.provider === "openai" ? "OpenAI" : o.provider === "gemini" ? "Gemini" : o.provider === "openrouter" ? "Your OpenRouter model" : o.provider === "compatible" ? "Your AI on this Mac" : "The demo";
  const extra = o.choice === "claude" ? " Claude can also use Jarvis from the Claude app." : "";
  return { engine: "mac", label: `Voice: on this Mac. ${who} decides and acts.${extra}` };
}
