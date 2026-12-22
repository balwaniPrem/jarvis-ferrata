import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { GeminiLive, OpenAIRealtime, nodeSocket, voiceLabel, type SocketLike, type ToolCall } from "../src/voice/realtime.ts";

/** A pretend provider: records what the client sent, and lets the test send events back. */
function fakeSocket() {
  const sent: Record<string, unknown>[] = [];
  let url = "", headers: Record<string, string> = {};
  const s: SocketLike & { serverSends(m: unknown): void } = {
    onopen: null, onmessage: null, onerror: null, onclose: null,
    send: (d) => { sent.push(JSON.parse(d)); },
    close: () => s.onclose?.({}),
    serverSends: (m) => s.onmessage?.({ data: JSON.stringify(m) }),
  };
  const factory = (u: string, h: Record<string, string>) => { url = u; headers = h; setTimeout(() => s.onopen?.({}), 0); return s; };
  return { s, sent, factory, get url() { return url; }, get headers() { return headers; } };
}

test("OpenAI Realtime: connect, configure, stream audio, play replies, tool calls through Jarvis, barge-in", async () => {
  const f = fakeSocket();
  const events: string[] = [], audio: Buffer[] = [], calls: ToolCall[] = [];
  const rt = new OpenAIRealtime({ key: "sk-test-123456789", socket: f.factory, events: {
    audio: (b) => audio.push(b), speechStarted: () => events.push("speech-started"), toolCall: (c) => calls.push(c), turnDone: () => events.push("done"),
  } });
  const ready = rt.connect();
  await new Promise((r) => setTimeout(r, 1));
  assert.equal(f.url, "wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1");
  assert.equal(f.headers.Authorization, "Bearer sk-test-123456789");
  f.s.serverSends({ type: "session.created" });
  const upd = f.sent[0] as { type: string; session: { type: string; audio: { input: { format: unknown; turn_detection: { type: string; interrupt_response: boolean } }; output: { voice: string } }; tools: { type: string; name: string }[] } };
  assert.equal(upd.type, "session.update");
  assert.equal(upd.session.type, "realtime");
  assert.deepEqual(upd.session.audio.input.format, { type: "audio/pcm", rate: 24000 });
  assert.equal(upd.session.audio.input.turn_detection.type, "semantic_vad");
  assert.equal(upd.session.audio.input.turn_detection.interrupt_response, true);
  assert.deepEqual(upd.session.tools.map((t) => [t.type, t.name]), [["function", "look"], ["function", "act"], ["function", "stop"]]);
  f.s.serverSends({ type: "session.updated" });
  await ready;
  rt.sendAudio(Buffer.from([1, 2, 3, 4]));
  assert.deepEqual(f.sent[1], { type: "input_audio_buffer.append", audio: Buffer.from([1, 2, 3, 4]).toString("base64") });
  f.s.serverSends({ type: "response.output_audio.delta", delta: Buffer.from("pcm").toString("base64") });
  assert.equal(audio[0]!.toString(), "pcm");
  f.s.serverSends({ type: "input_audio_buffer.speech_started" });
  assert.deepEqual(events, ["speech-started"]);
  f.s.serverSends({ type: "response.done", response: { status: "completed", output: [{ type: "function_call", name: "act", call_id: "c1", arguments: '{"command":"open \\"Finder\\""}' }] } });
  assert.deepEqual(calls[0], { id: "c1", name: "act", args: { command: 'open "Finder"' } });
  rt.sendToolResult(calls[0]!, "done: Opened Finder.");
  assert.deepEqual(f.sent.slice(-2), [
    { type: "conversation.item.create", item: { type: "function_call_output", call_id: "c1", output: JSON.stringify({ result: "done: Opened Finder." }) } },
    { type: "response.create" },
  ]);
  rt.cancel();
  assert.deepEqual(f.sent.at(-1), { type: "response.cancel" });
  f.s.serverSends({ type: "response.done", response: { status: "completed", output: [] } });
  assert.deepEqual(events, ["speech-started", "done"]);
});

test("OpenAI Realtime: an error before ready rejects, with the provider's message", async () => {
  const f = fakeSocket();
  const rt = new OpenAIRealtime({ key: "k", socket: f.factory, events: {} });
  const p = rt.connect();
  await new Promise((r) => setTimeout(r, 1));
  f.s.serverSends({ type: "error", error: { message: "Incorrect API key" } });
  await assert.rejects(p, /OpenAI Realtime: Incorrect API key/);
});

test("Gemini Live: key in the address, setup, 16 kHz audio in, audio out, tool calls, interruption", async () => {
  const f = fakeSocket();
  const events: string[] = [], audio: Buffer[] = [], calls: ToolCall[] = [];
  const g = new GeminiLive({ key: "AIza-test", socket: f.factory, events: { audio: (b) => audio.push(b), speechStarted: () => events.push("interrupted"), toolCall: (c) => calls.push(c), turnDone: () => events.push("turn") } });
  const ready = g.connect();
  await new Promise((r) => setTimeout(r, 2));
  assert.equal(f.url, "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=AIza-test");
  const setup = f.sent[0] as { setup: { model: string; generationConfig: { responseModalities: string[] }; tools: { functionDeclarations: { name: string }[] }[] } };
  assert.equal(setup.setup.model, "models/gemini-live-1");
  assert.deepEqual(setup.setup.generationConfig.responseModalities, ["AUDIO"]);
  assert.deepEqual(setup.setup.tools[0]!.functionDeclarations.map((d) => d.name), ["look", "act", "stop"]);
  f.s.serverSends({ setupComplete: {} });
  await ready;
  g.sendAudio(Buffer.from([9, 9]));
  assert.deepEqual(f.sent[1], { realtimeInput: { audio: { data: Buffer.from([9, 9]).toString("base64"), mimeType: "audio/pcm;rate=16000" } } });
  f.s.serverSends({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: Buffer.from("hi").toString("base64") } }] } } });
  assert.equal(audio[0]!.toString(), "hi");
  f.s.serverSends({ serverContent: { interrupted: true } });
  f.s.serverSends({ toolCall: { functionCalls: [{ id: "f1", name: "look", args: {} }] } });
  assert.deepEqual(calls[0], { id: "f1", name: "look", args: {} });
  g.sendToolResult(calls[0]!, "Finder is in front.");
  assert.deepEqual(f.sent.at(-1), { toolResponse: { functionResponses: [{ id: "f1", name: "look", response: { result: "Finder is in front." } }] } });
  f.s.serverSends({ serverContent: { turnComplete: true } });
  assert.deepEqual(events, ["interrupted", "turn"]);
});

test("Node's own WebSocket sends the Authorization header (a real local WebSocket server)", async () => {
  let seenAuth = "";
  const server = createServer();
  const open: { destroy(): void }[] = [];
  server.on("upgrade", (req, socket) => {
    open.push(socket);
    seenAuth = String(req.headers.authorization ?? "");
    const accept = createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const msg = Buffer.from(JSON.stringify({ type: "session.created" }));
    socket.write(Buffer.concat([Buffer.from([0x81, msg.length]), msg]));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as { port: number }).port;
  const got = await new Promise<string>((resolve, reject) => {
    const s = nodeSocket(`ws://127.0.0.1:${port}/v1/realtime`, { Authorization: "Bearer sk-local" });
    s.onmessage = (ev) => { resolve(typeof ev.data === "string" ? ev.data : Buffer.from(ev.data as ArrayBuffer).toString()); s.close(); };
    s.onerror = () => reject(new Error("socket error"));
  });
  for (const sock of open) sock.destroy();
  server.close();
  assert.equal(seenAuth, "Bearer sk-local");
  assert.match(got, /session.created/);
});

test("which voice is in use, in plain words", () => {
  assert.equal(voiceLabel({ provider: "codex", hasOpenAIKey: false, hasGeminiKey: false, speech: "macos" }).label, "Voice: on this Mac. ChatGPT decides and acts.");
  assert.equal(voiceLabel({ provider: "openai", hasOpenAIKey: true, hasGeminiKey: false, speech: "macos" }).label, "Voice and actions: OpenAI Realtime");
  assert.equal(voiceLabel({ provider: "gemini", hasOpenAIKey: false, hasGeminiKey: true, speech: "macos" }).engine, "gemini");
  assert.equal(voiceLabel({ provider: "anthropic", hasOpenAIKey: false, hasGeminiKey: false, speech: "macos" }).label, "Voice: on this Mac. Claude decides and acts.");
  assert.equal(voiceLabel({ provider: "openai", hasOpenAIKey: false, hasGeminiKey: false, speech: "macos" }).engine, "mac");
});
