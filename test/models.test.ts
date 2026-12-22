import { test } from "node:test";
import assert from "node:assert/strict";
import { Anthropic, Gemini, OpenAICompatible } from "../src/models/http.ts";
import { buildModel, parseModelSpec } from "../src/models/index.ts";
import { demoAnswer, splitSteps } from "../src/models/demo.ts";
import { transcribe } from "../src/models/speech.ts";
import { defaultConfig } from "../src/config.ts";
import { MemorySecrets } from "../src/secrets.ts";
import type { ChatRequest, FetchFn } from "../src/models/types.ts";
import { disclosure, hasAccepted, isLocalHost } from "../src/disclosure.ts";

/** A fetch that never touches the network: it records the request and answers from the test. */
function fakeFetch(status: number, body: unknown) {
  const calls: { url: string; headers: Record<string, string>; body: string | FormData }[] = [];
  const fn: FetchFn = async (url, init) => { calls.push({ url, headers: init.headers, body: init.body }); return { ok: status < 400, status, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) }; };
  return { fn, calls };
}
const KEY = "sk-test-0123456789abcdef";
const req: ChatRequest = { system: "sys", messages: [{ role: "user", parts: [{ type: "text", text: "hi" }, { type: "image", mime: "image/jpeg", data: "AAAA" }] }] };

test("OpenAI: chat completions with the image as a data URL, key as a bearer token", async () => {
  const f = fakeFetch(200, { choices: [{ message: { content: 'done "x"' } }] });
  const m = new OpenAICompatible({ provider: "openai", model: "gpt-x", baseUrl: "https://api.openai.com/v1", key: KEY, fetchFn: f.fn });
  assert.equal(await m.complete(req), 'done "x"');
  assert.equal(f.calls[0]!.url, "https://api.openai.com/v1/chat/completions");
  assert.equal(f.calls[0]!.headers.authorization, `Bearer ${KEY}`);
  const b = JSON.parse(f.calls[0]!.body as string);
  assert.equal(b.model, "gpt-x");
  assert.equal(b.messages[0].role, "system");
  assert.equal(b.messages[1].content[1].image_url.url, "data:image/jpeg;base64,AAAA");
  assert.ok(b.max_completion_tokens);
});

test("a compatible server: no key needed, max_tokens", async () => {
  const f = fakeFetch(200, { choices: [{ message: { content: "ok" } }] });
  const m = new OpenAICompatible({ provider: "compatible", model: "llava", baseUrl: "http://127.0.0.1:11434/v1/", key: null, fetchFn: f.fn });
  await m.complete(req);
  assert.equal(f.calls[0]!.url, "http://127.0.0.1:11434/v1/chat/completions");
  assert.equal(f.calls[0]!.headers.authorization, undefined);
  assert.ok(JSON.parse(f.calls[0]!.body as string).max_tokens);
});

test("Anthropic: messages API, x-api-key, version header, base64 image block", async () => {
  const f = fakeFetch(200, { content: [{ type: "text", text: "ok" }], stop_reason: "end_turn" });
  const m = new Anthropic({ model: "claude-opus-5-5", key: KEY, fetchFn: f.fn });
  assert.equal(await m.complete(req), "ok");
  assert.equal(f.calls[0]!.url, "https://api.anthropic.com/v1/messages");
  assert.equal(f.calls[0]!.headers["x-api-key"], KEY);
  assert.equal(f.calls[0]!.headers["anthropic-version"], "2026-10-21");
  const b = JSON.parse(f.calls[0]!.body as string);
  assert.equal(b.system, "sys");
  assert.deepEqual(b.messages[0].content[1], { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "AAAA" } });
  assert.equal(b.temperature, undefined);
});

test("Gemini: key in a header, never in the address", async () => {
  const f = fakeFetch(200, { candidates: [{ content: { parts: [{ text: "ok" }] } }] });
  const m = new Gemini({ model: "gemini-x", key: KEY, fetchFn: f.fn });
  assert.equal(await m.complete(req), "ok");
  assert.ok(!f.calls[0]!.url.includes(KEY));
  assert.equal(f.calls[0]!.headers["x-goog-api-key"], KEY);
  const b = JSON.parse(f.calls[0]!.body as string);
  assert.deepEqual(b.contents[0].parts[1], { inline_data: { mime_type: "image/jpeg", data: "AAAA" } });
});

test("a provider's error never carries the key", async () => {
  const f = fakeFetch(401, { error: { message: `Invalid key ${KEY}` } });
  const m = new Anthropic({ model: "m", key: KEY, fetchFn: f.fn });
  await assert.rejects(m.complete(req), (e: Error) => !e.message.includes(KEY) && /401/.test(e.message) && e.message.includes("[key]"));
});

test("model ids are configuration; a missing key says how to set it", async () => {
  const c = defaultConfig();
  c.models.anthropic.model = "claude-sonnet-5-5";
  const s = new MemorySecrets();
  await assert.rejects(buildModel("anthropic", c, s), /jarvis model key anthropic/);
  await s.set("anthropic", KEY);
  assert.equal((await buildModel("anthropic", c, s)).model, "claude-sonnet-5-5");
  assert.equal((await buildModel("anthropic", c, s, { model: "claude-opus-5-5" })).model, "claude-opus-5-5");
  assert.deepEqual(parseModelSpec("openrouter:anthropic/claude-opus-5-5"), { provider: "openrouter", model: "anthropic/claude-opus-5-5" });
  assert.throws(() => parseModelSpec("ferrata"), /not a provider/);
});

test("the demo model needs no key and no network, and is deterministic", async () => {
  const m = await buildModel("demo", defaultConfig(), new MemorySecrets());
  assert.equal(m.host, null);
  const obs = 'Mode: drive\nTask: click Send\n#1 AXButton "Send" 1,1 1x1';
  const r: ChatRequest = { system: "", messages: [{ role: "user", parts: [{ type: "text", text: obs }] }] };
  assert.equal(await m.complete(r), "click #1");
  assert.equal(await m.complete(r), "click #1");
  assert.deepEqual(splitSteps("open Mail, then type \"hi\", then press cmd+enter").map((s) => s.kind), ["open", "type", "press"]);
  assert.match(demoAnswer({ system: "", messages: [{ role: "user", parts: [{ type: "text", text: "Mode: drive\nTask: juggle" }] }] }), /^ask/);
});

test("speech: OpenAI-compatible transcription, multipart, key only to that provider", async () => {
  const c = defaultConfig();
  c.speech = { provider: "compatible", model: "whisper-1", baseUrl: "http://127.0.0.1:8080/v1" };
  const f = fakeFetch(200, { text: "open TextEdit" });
  assert.equal(await transcribe(Buffer.from("RIFF"), "audio/wav", c, new MemorySecrets(), f.fn), "open TextEdit");
  assert.equal(f.calls[0]!.url, "http://127.0.0.1:8080/v1/audio/transcriptions");
  assert.ok(f.calls[0]!.body instanceof FormData);
  c.speech.provider = "none";
  await assert.rejects(transcribe(Buffer.from(""), "audio/wav", c, new MemorySecrets(), f.fn), /Voice is off/);
});

test("the disclosure says what goes where, in plain words, and nothing to Ferrata", () => {
  const c = defaultConfig();
  const lines = disclosure("anthropic", c).join("\n");
  assert.match(lines, /api\.anthropic\.com/);
  assert.match(lines, /picture of the window Jarvis is working in, even when it is behind your other windows/);
  assert.match(lines, /never sent to any model or to Ferrata Labs/);
  assert.match(disclosure("compatible", c).join("\n"), /on your computer/);
  assert.match(disclosure("demo", c).join("\n"), /Nothing leaves this computer/);
  assert.equal(hasAccepted("anthropic", c), false);
  assert.equal(hasAccepted("demo", c), true);
  assert.ok(isLocalHost("127.0.0.1:11434") && !isLocalHost("api.openai.com"));
});

test("model names in plain words: Codex with none set uses its default", async () => {
  const { modelLabel } = await import("../src/cli.ts");
  const c = defaultConfig();
  assert.equal(modelLabel("codex", c), "Codex's default model");
  c.models.codex.model = "gpt-x";
  assert.equal(modelLabel("codex", c), "model gpt-x");
  assert.equal(modelLabel("anthropic", c), "model claude-opus-5-5");
});

test("the short disclosures are three or four plain lines", async () => {
  const { shortDisclosure } = await import("../src/disclosure.ts");
  const c = defaultConfig();
  for (const [choice, p] of [["chatgpt", "codex"], ["claude", "demo"], ["other", "compatible"], ["other", "anthropic"], ["other", "demo"]] as const) {
    const l = shortDisclosure(choice, p, c);
    assert.ok(l.length >= 3 && l.length <= 4, `${choice} ${p}`);
    assert.ok(l.every((x) => !/—|provider|token|MCP/i.test(x)), `${choice} ${p}`);
  }
});
