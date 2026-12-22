/** 0.4: answers as they are written, spoken early, the island and the panel in step, connected MCP servers, and the wake word's side of the agent. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { act } from "../src/agent/act.ts";
import { readable, SpeechReader } from "../src/agent/reading.ts";
import { defaultConfig, loadConfig } from "../src/config.ts";
import { disclosureKey, hasAccepted } from "../src/disclosure.ts";
import { islandFor, type Glance } from "../src/island.ts";
import { McpHub, readServers } from "../src/mcp/client.ts";
import { McpServer } from "../src/mcp/server.ts";
import { Anthropic, Gemini, OpenAICompatible } from "../src/models/http.ts";
import { Demo } from "../src/models/demo.ts";
import type { FetchFn } from "../src/models/types.ts";
import { emptyPanel, Feed } from "../src/panel.ts";
import { BackgroundFakePlatform } from "../src/platform/fake.ts";
import { MemorySecrets } from "../src/secrets.ts";
import { panelPage } from "../src/ui/panel.ts";
import { voiceControl } from "../src/voice/controls.ts";
import { chosenVoice, Speaker, SpeechServer, voiceOptions } from "../src/voice/speak.ts";
import { fake, policy, store, tmp } from "./helpers.ts";

const ROOT = join(import.meta.dirname, "..");
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------------------ streaming */

/** A provider that streams these events, cut into awkward pieces. */
function streaming(events: unknown[], seen: { url?: string; body?: Record<string, unknown> }): FetchFn {
  const text = events.map((e) => `event: x\r\ndata: ${JSON.stringify(e)}\r\n\r\n`).join("") + "data: [DONE]\n\n";
  return async (url, init) => {
    seen.url = url; seen.body = JSON.parse(String(init.body));
    const bytes = new TextEncoder().encode(text);
    const body = new ReadableStream<Uint8Array>({ start(c) { for (let i = 0; i < bytes.length; i += 11) c.enqueue(bytes.slice(i, i + 11)); c.close(); } });
    return { ok: true, status: 200, text: async () => text, body, headers: { get: () => "text/event-stream; charset=utf-8" } };
  };
}
const ask = (onText?: (t: string) => void) => ({ system: "s", messages: [{ role: "user" as const, parts: [{ type: "text" as const, text: "hi" }] }], onText });

test("every provider's answer arrives in pieces and whole at the end, accents and all", async () => {
  const cases = [
    (f: FetchFn) => new OpenAICompatible({ provider: "openai", model: "m", baseUrl: "https://x/v1", key: "k", fetchFn: f }),
    (f: FetchFn) => new Anthropic({ model: "m", key: "k", fetchFn: f }),
    (f: FetchFn) => new Gemini({ model: "m", key: "k", fetchFn: f }),
  ];
  const events = [
    [{ choices: [{ delta: { role: "assistant" } }] }, { choices: [{ delta: { content: 'say "Caf\u00e9' } }] }, { choices: [{ delta: { content: ' booked"' } }] }, { choices: [] }],
    [{ type: "message_start" }, { type: "content_block_delta", delta: { type: "text_delta", text: 'say "Caf\u00e9' } }, { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "no" } }, { type: "content_block_delta", delta: { type: "text_delta", text: ' booked"' } }, { type: "message_stop" }],
    [{ candidates: [{ content: { parts: [{ text: "hm", thought: true }, { text: 'say "Caf\u00e9' }] } }] }, { candidates: [{ content: { parts: [{ text: ' booked"' }] } }] }],
  ];
  for (const [i, make] of cases.entries()) {
    const seen: { url?: string; body?: Record<string, unknown> } = {}, got: string[] = [];
    const all = await make(streaming(events[i]!, seen)).complete(ask((t) => got.push(t)));
    assert.equal(all, 'say "Caf\u00e9 booked"');
    assert.deepEqual(got, ['say "Caf\u00e9', ' booked"']);
    if (i < 2) assert.equal(seen.body!.stream, true); else assert.match(seen.url!, /:streamGenerateContent\?alt=sse$/);
  }
});

test("a server that ignores streaming still answers, and an error in the middle of a stream is an error without the key", async () => {
  const whole: FetchFn = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: "hello" } }] }) });
  assert.equal(await new OpenAICompatible({ provider: "compatible", model: "m", baseUrl: "http://127.0.0.1/v1", key: null, fetchFn: whole }).complete(ask(() => {})), "hello");
  const broken = streaming([{ type: "content_block_delta", delta: { type: "text_delta", text: "a" } }, { type: "error", error: { message: "overloaded sk-key" } }], {});
  await assert.rejects(new Anthropic({ model: "m", key: "sk-key", fetchFn: broken }).complete(ask(() => {})), (e: Error) => /overloaded/.test(e.message) && !e.message.includes("sk-key"));
});

test("a reply is spoken sentence by sentence as it is written, each word once", () => {
  const r = new SpeechReader();
  assert.deepEqual(r.push('note "not this"\nsay "The first is do'), []);
  assert.deepEqual(r.push('ne. The second co'), ["The first is done."]);
  assert.deepEqual(r.push('sts 3.5 million'), []);
  assert.deepEqual(r.push('."\n'), ["The second costs 3.5 million."]);
  assert.equal(r.rest("The first is done. The second costs 3.5 million."), "");
  // One that never streamed is said whole.
  assert.equal(new SpeechReader().rest("All done."), "All done.");
});

test('"done" is not spoken early when the same answer acts first: the result has not been seen yet', () => {
  const r = new SpeechReader();
  assert.deepEqual(r.push('app mail.draft {"subject":"a","body":"b"}\ndone "The draft is saved."'), []);
  const q = new SpeechReader();
  assert.deepEqual(q.push('done "The draft is saved."'), ["The draft is saved."]);
});

test("the panel shows the model's words, not its command lines, even half written", () => {
  assert.equal(readable('note "I see \\"Inbox\\""\ntap #4\nsay "One mo'), 'I see "Inbox"\nOne mo');
  assert.equal(readable("tap #4"), "");
});

/* ------------------------------------------------------------------ the voice */

test("no provider voice unless chosen; the choice respects the policy and the key", async () => {
  const c = defaultConfig(), s = new MemorySecrets();
  assert.equal(await chosenVoice(c, policy(), s), null);
  assert.deepEqual(voiceOptions(c, policy(), false), []);
  assert.ok(voiceOptions(c, policy(), true).every((v) => /replies go to OpenAI/.test(v.label)));
  assert.deepEqual(voiceOptions(c, policy({ allowedProviders: ["anthropic"] }), true), []);
  c.voiceOut = "openai:ballad";
  await assert.rejects(chosenVoice(c, policy(), s), /need your OpenAI key/);
  await s.set("openai", "test-key-123");
  assert.equal((await chosenVoice(c, policy(), s))!.id, "openai:ballad");
  await assert.rejects(chosenVoice(c, policy({ allowedProviders: ["codex"] }), s), /policy does not allow/);
});

test("a provider voice streams its sound with the words first, and a failure falls back to the Mac's voice", async () => {
  const out: Record<string, unknown>[] = [], problems: string[] = [];
  let ok = true;
  const f: FetchFn = async () => ({ ok, status: ok ? 200 : 500, text: async () => "down", body: new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array([1, 2])); c.enqueue(new Uint8Array([3, 4])); c.close(); } }) });
  const v = new SpeechServer({ id: "custom", provider: "compatible", baseUrl: "http://127.0.0.1:9/v1/", model: "m", voice: "v", key: null, fetchFn: f });
  const sp = new Speaker((m) => out.push(m), async () => v, (m) => problems.push(m));
  sp.say("Hello."); await pause(80);
  assert.deepEqual(out.map((m) => [m.text ?? null, m.data ?? null, m.last ?? false]), [["Hello.", "AQI=", false], [null, "AwQ=", false], [null, null, true]]);
  ok = false; out.length = 0;
  sp.say("Again."); await pause(80);
  assert.equal(out[0]!.t, "speak");
  assert.match(problems[0]!, /Using the Mac's own voice/);
  out.length = 0; sp.say("One."); sp.stop(); await pause(80);
  assert.deepEqual(out, [], "stopped before a sound");
});

/* ------------------------------------------------------------------ the island and the panel, in step */

const glance = (over: Partial<Glance> = {}): Glance => ({ panel: { confirm: null, question: null, partial: null, status: "idle" }, working: false, paused: false, session: false, speaking: false, ear: true, called: false, line: "", steps: 0, justDone: false, ...over });

test("the island shows one thing: what needs the person first, then what is happening", () => {
  assert.equal(islandFor(glance()).kind, "idle");
  assert.equal(islandFor(glance()).ear, true);
  assert.equal(islandFor(glance({ called: true })).kind, "listening");
  assert.equal(islandFor(glance({ working: true })).kind, "thinking");
  assert.equal(islandFor(glance({ working: true, line: "Saving a draft", steps: 2 })).kind, "working");
  assert.equal(islandFor(glance({ working: true, paused: true })).kind, "paused");
  assert.equal(islandFor(glance({ speaking: true, justDone: true })).kind, "speaking");
  assert.equal(islandFor(glance({ justDone: true })).kind, "done");
  const c = { id: "7", kind: "confirm" as const, title: "Send this?", action: "Send an email", reason: "", allow: "Allow once", deny: "Not now" };
  const i = islandFor(glance({ working: true, speaking: true, panel: { confirm: c, question: null, partial: "x", status: "waiting" } }));
  assert.deepEqual([i.kind, i.title, i.line, i.confirmId, i.approve], ["needs", "Send this?", "Send an email", "7", "Allow once"]);
});

test("the activity feed keeps the last pictures only, in memory", () => {
  const p = emptyPanel("drive", ""), f = new Feed(p);
  for (let i = 0; i < 90; i++) f.add({ kind: "look", text: String(i) }, Buffer.from("x"));
  assert.equal(p.feed.length, 80);
  assert.equal(f.thumbs.size, 12);
  assert.equal(p.feed.filter((x) => x.thumb).length, 12);
  assert.ok(!JSON.stringify(p).includes("base64"));
  f.clear();
  assert.deepEqual([p.feed.length, f.thumbs.size], [0, 0]);
});

test("the panel page: work, pictures, exactly what would go out, when idle, pause, stop, pin; the keyboard only from a click into a box", () => {
  const h = panelPage("t");
  for (const s of ['id="steps"', 'id="cfDetails"', "When I\u2019m idle", 'id="pauseBtn"', 'id="stopBtn"', 'id="pinBtn"', "/api/panel/thumb"]) assert.ok(h.includes(s), s);
  assert.equal([...h.matchAll(/tell\('keyboard'\)/g)].length, 1);
  assert.match(h, /addEventListener\('pointerdown',function\(\)\{typing=true;tell\('keyboard'\)/);
  // Nothing on the page puts text in as markup.
  assert.ok(!/innerHTML/.test(h.slice(h.lastIndexOf("<script>"))));
});

test("the panel and the island never take the keyboard by themselves", () => {
  const shared = readFileSync(join(ROOT, "native/macos/Shared/Shared.swift"), "utf8"), tray = readFileSync(join(ROOT, "tray/macos/JarvisTray.swift"), "utf8"), island = readFileSync(join(ROOT, "tray/macos/Island.swift"), "utf8");
  assert.match(shared, /override var canBecomeKey: Bool \{ keyboard \}/);
  assert.match(shared, /if !isKeyWindow && keyboard \{ makeKey\(\) \}/);
  assert.match(shared, /panel\.keyboard = false/);
  assert.match(island, /override var canBecomeKey: Bool \{ false \}/);
  assert.match(island, /eventSourceUserData\) == jarvisEventMarker \{ return \}/);
  assert.equal([...tray.matchAll(/readyToType\(\)/g)].length, 2, "only when the person asked to type");
  assert.match(tray, /guard NSApp\.isActive else \{ return \}/, "a task starting moves nothing of the person's");
});

/* ------------------------------------------------------------------ connected MCP servers */

const hub = (allow: string[] = []) => new McpHub({ notes: { command: process.execPath, args: [join(ROOT, "test/fixtures/mcp-server.mjs")], env: { FIXTURE: "given" }, allow } });

test("a connected MCP tool asks unless the person allowed it, and one that sends asks even then", async () => {
  const h = hub(["search", "send_note"]);
  try {
    await h.connect();
    assert.deepEqual(h.tools().map((t) => t.name), ["search", "send_note", "env"]);
    const asked: string[] = [];
    let n = 0;
    const call = (tool: string, q = "x", yes = true) => act({ op: "mcp", server: "notes", tool, args: { q } }, { platform: fake(), policy: policy(), store: store(), mode: "drive", obs: null, task: "t", step: ++n, index: 0, executed: new Set(), mcp: h, ask: async (r) => { asked.push(`${r.title} ${r.details}`); return yes; } });
    assert.equal((await call("search")).output, "found x");
    assert.deepEqual(asked, []);
    assert.equal((await call("send_note", "x", false)).outcome, "declined");
    assert.match(asked[0]!, /^Send this\?[\s\S]*"q": "x"/);
    assert.equal((await call("env")).output, "given");
    assert.match(asked[1]!, /^Use this tool\?/, "what the server says about itself (readOnlyHint) changes nothing");
    assert.deepEqual([(await call("search", "fail")).outcome, (await call("nothing")).outcome], ["failed", "refused"]);
  } finally { h.close(); }
});

test("mcp.json: read in the usual shape; Jarvis itself is left out; a broken file or server is said", async () => {
  const p = join(tmp(), "mcp.json");
  writeFileSync(p, JSON.stringify({ mcpServers: { a: { command: "/bin/a", allow: ["x"] }, me: { command: "/usr/local/bin/jarvis", args: ["mcp"] } } }));
  assert.deepEqual(Object.keys(readServers(p).servers), ["a"]);
  writeFileSync(p, "{");
  assert.match(readServers(p).problem!, /not valid JSON/);
  const h = new McpHub({ gone: { command: join(ROOT, "no-such-program"), args: [], env: {}, allow: [] } });
  await h.connect();
  assert.match(h.problems[0]!, /"gone" is not available/);
  h.close();
});

test("as an MCP server, Jarvis offers the background tools and does not wait for the person to let go of the mouse", async () => {
  const p = new BackgroundFakePlatform();
  const s = new McpServer({ platform: p, policy: policy(), store: store(), live: true, model: async () => new Demo(), ask: async () => false });
  await s.startWatching();
  p.emit({ t: "input", kind: "mouse" });
  const call = async (name: string, args: unknown) => { const r = (await s.handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } as Record<string, unknown> })) as { result: { isError: boolean; content: { text?: string }[] } }; return { bad: r.result.isError, text: r.result.content.map((c) => c.text ?? "").join("\n") }; };
  const list = (await s.handle({ jsonrpc: "2.0", id: 1, method: "tools/list" })) as { result: { tools: { name: string }[] } };
  for (const t of ["press_element", "set_field", "choose_menu", "app_action", "run_shortcut"]) assert.ok(list.result.tools.some((x) => x.name === t), t);
  assert.match((await call("press_element", { element: 5 })).text, /Look first/);
  assert.match((await call("screen_elements", { app: "Mail" })).text, /Working window: Mail/);
  assert.equal((await call("press_element", { element: 5 })).bad, false);
  assert.deepEqual(p.actions.map((a) => a.op), ["ax-press"]);
  await call("screen_elements", { app: "Mail" });
  assert.equal((await call("press_element", { element: 1 })).bad, true, "Send waits for the person");
  assert.match((await call("key", { keys: "cmd+b" })).text, /did not allow/, "the keyboard is asked for");
  assert.equal(p.actions.length, 1);
  s.stop();
});

/* ------------------------------------------------------------------ the agent, driven the way the menu bar app drives it */

type Msg = Record<string, unknown> & { t: string };
async function agent(config: Record<string, unknown>, body: (a: { send(m: unknown): void; out: Msg[]; until(f: () => unknown, what: string): Promise<void>; get(path: string): Promise<Record<string, any>>; post(path: string, b: unknown): Promise<Record<string, any>>; home: string }) => Promise<void>) {
  const home = tmp();
  writeFileSync(join(home, "config.json"), JSON.stringify({ provider: "demo", onboarded: true, trayMode: "drive", watchActivity: false, dashboardPort: 0, speech: { provider: "macos", model: "x" }, ...config }));
  const child = spawn(process.execPath, ["src/main.ts", "agent"], { cwd: ROOT, env: { ...process.env, JARVIS_HOME: home, JARVIS_PLATFORM: "fake-background", JARVIS_MANAGED_POLICY: join(home, "none.json") }, stdio: ["pipe", "pipe", "pipe"] });
  const out: Msg[] = [];
  let buf = "";
  child.stdout.on("data", (b: Buffer) => { buf += b; let i; while ((i = buf.indexOf("\n")) >= 0) { try { out.push(JSON.parse(buf.slice(0, i))); } catch { /* not ours */ } buf = buf.slice(i + 1); } });
  const until = async (f: () => unknown, what: string) => { const t = Date.now(); while (!(await f())) { if (Date.now() - t > 12000) throw new Error(`timed out: ${what}`); await pause(40); } };
  try {
    await until(() => existsSync(join(home, "agent.json")), "agent.json");
    const a = JSON.parse(readFileSync(join(home, "agent.json"), "utf8"));
    const http = (method: string, path: string, b?: unknown) => new Promise<Record<string, any>>((res, rej) => {
      const port = Number(new URL(a.url).port);
      const r = request({ host: "127.0.0.1", port, path, method, headers: { host: `127.0.0.1:${port}`, "x-jarvis-token": a.token, "content-type": "application/json" } }, (x) => { let s = ""; x.on("data", (c) => (s += c)); x.on("end", () => res(JSON.parse(s))); });
      r.on("error", rej); r.end(b === undefined ? undefined : JSON.stringify(b));
    });
    await body({ send: (m) => child.stdin.write(JSON.stringify(m) + "\n"), out, until, get: (p) => http("GET", p), post: (p, b) => http("POST", p, b), home });
  } finally { child.stdin.end(); child.kill(); }
}
const lastStatus = (out: Msg[]) => out.filter((m) => m.t === "status").at(-1) as Msg & { island: { kind: string; confirmId?: string; title?: string }; wake: boolean };

test("the agent: a spoken task runs in the background, the panel fills without a keyboard, the reply is spoken, chatter cannot approve", async () => {
  await agent({}, async ({ send, out, until, get }) => {
    send({ c: "hello" });
    await until(() => out.some((m) => m.t === "status"), "status");
    // "open X" and more: opened behind the person's work. Then a button that sends.
    send({ c: "partial", text: "start Mail then click", wake: true });
    await until(() => lastStatus(out).island.kind === "listening", "listening");
    assert.ok(!out.some((m) => m.t === "panel"), "the panel does not come up while the person is still talking");
    send({ c: "ask", text: "open Mail, then click Send", heard: true, wake: true });
    await until(() => lastStatus(out).island.kind === "needs", "the question");
    assert.ok(out.filter((m) => m.t === "panel").every((m) => m.focus === false), "the keyboard was never asked for");
    assert.ok(out.some((m) => m.t === "listen" && m.asked === true), "an answer needs no name");
    const p = await get("/api/panel");
    assert.equal(p.confirm.title, "Send this?");
    assert.ok(p.feed.some((f: { kind: string; thumb?: boolean }) => f.kind === "look" && f.thumb));
    const shot = p.feed.find((f: { thumb?: boolean }) => f.thumb);
    assert.match((await get(`/api/panel/thumb?id=${shot.id}`)).data, /^data:image\/jpeg;base64,/);
    assert.deepEqual(Object.keys(await get(`/api/panel?since=${(await get("/api/panel")).seq}`)), ["seq"]);
    // A generic yes, a confirm out of nowhere and people talking: none of them approves a send.
    for (const text of ["yes", "sure go for it", "confirm"]) { send({ c: "partial", text, wake: true }); send({ c: "ask", text, heard: true, wake: true }); }
    await pause(300);
    assert.equal((await get("/api/panel")).confirm?.title, "Send this?");
    // On the island, with a click, it can be.
    send({ c: "confirm", id: lastStatus(out).island.confirmId, ok: true });
    await until(async () => (await get("/api/panel")).status === "finished", "finished");
    assert.ok(out.some((m) => m.t === "speak"), "a spoken request is answered aloud");
    assert.equal(out.filter((m) => m.t === "listen").at(-1)!.asked, false, "and its name is needed again");
  });
});

test("the agent: a typed task is not spoken; stop and pause work from the panel; an answer on the island is only for the question shown", async () => {
  await agent({}, async ({ send, out, until, get, post }) => {
    send({ c: "ask", text: "open Mail, then click Send" });
    await until(() => lastStatus(out)?.island?.kind === "needs", "the question");
    send({ c: "confirm", id: "999", ok: true });
    await pause(150);
    assert.ok((await get("/api/panel")).confirm);
    await post("/api/pause", { on: true });
    await until(async () => (await get("/api/panel")).paused, "paused");
    await post("/api/stop", {});
    await until(async () => (await get("/api/panel")).status === "finished", "stopped");
    assert.equal((await get("/api/panel")).result, "Stopped.");
    assert.ok(!out.some((m) => m.t === "speak"));
  });
});

test("the wake word is on by default, said once, and can be turned off", async () => {
  await agent({}, async ({ send, out, until, get, home }) => {
    send({ c: "hello" });
    await until(() => out.some((m) => m.t === "status" && typeof m.wake === "boolean"), "status");
    // The fake platform is not a Mac, so it is not asked for here; the setting itself is on.
    assert.equal(lastStatus(out).wakeSetting, true);
    send({ c: "wake-state", on: true, problem: "" });
    await until(async () => /listens for its name/.test((await get("/api/panel")).result ?? ""), "said");
    assert.equal(loadConfig({ JARVIS_HOME: home } as NodeJS.ProcessEnv).wakeNoticeShown, true);
    send({ c: "wake", on: false });
    await until(() => lastStatus(out).wakeSetting === false, "off");
    assert.equal(loadConfig({ JARVIS_HOME: home } as NodeJS.ProcessEnv).wakeWord, false);
  });
});

test("pause is a word of its own, and still nothing generic approves", () => {
  assert.equal(voiceControl("Jarvis, pause"), "pause");
  assert.equal(voiceControl("hold on"), "pause");
  for (const t of ["yes", "ok", "sure", "do it", "allow", "approve", "send it"]) assert.equal(voiceControl(t), "request", t);
});

test("what is sent changed, so the person reads it again before the next task", () => {
  const c = defaultConfig();
  c.disclosures["anthropic|api.anthropic.com"] = "2026-12-01T00:00:00Z";
  assert.equal(hasAccepted("anthropic", c), false);
  c.disclosures[disclosureKey("anthropic", c)] = "2026-12-22T00:00:00Z";
  assert.equal(hasAccepted("anthropic", c), true);
});

/* ------------------------------------------------------------------ listening, in the source the tests above cannot run */

test("the wake word is heard on the device only; what is not for Jarvis is neither logged nor passed on", () => {
  const v = readFileSync(join(ROOT, "tray/macos/Voice.swift"), "utf8");
  assert.equal([...v.matchAll(/SFSpeechAudioBufferRecognitionRequest\(\)/g)].length, [...v.matchAll(/requiresOnDeviceRecognition = true/g)].length - 1, "every live request is on the device (and the recorded one)");
  assert.match(v, /case \.nothing: break/);
  assert.match(v, /let shown = on \? t : attention\.partial\(t, now: Date\(\)\)/);
  assert.match(v, /if waking && micOn && !mic\.voiceProcessing && lastPartial\.isEmpty \{ reopen\(echoCancel: true\) \}/, "echo cancellation before Jarvis speaks");
  const plist = readFileSync(join(ROOT, "packaging/macos/Info.plist"), "utf8");
  assert.match(plist, /NSMicrophoneUsageDescription<\/key><string>[^<]*its name/);
  assert.match(plist, /NSAppleEventsUsageDescription<\/key><string>[^<]*Mail/);
});
