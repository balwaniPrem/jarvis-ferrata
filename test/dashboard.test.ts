import { test } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { startDashboard, allowedHost, type SetupTools } from "../src/dashboard/server.ts";

const tools = (signedIn = false): SetupTools & { connected: string[] } => {
  const connected: string[] = [];
  return {
    connected,
    codexStatus: async () => ({ installed: true, signedIn, path: "/x/codex", detail: signedIn ? "Signed in to Codex using ChatGPT." : "Codex is not signed in." }),
    codexLogin: async () => ({ ok: true, message: "Your browser is opening." }),
    plan: async () => [{ target: "codex", name: "Codex (ChatGPT)", available: true, connected: false, shows: "codex mcp add jarvis -- /A mcp", detail: "" }],
    connect: async (t) => { connected.push(t); return { ok: true, message: "Added." }; },
    resetPermissions: async () => ({ ok: true, message: "reset" }),
  };
};
import { MemorySecrets } from "../src/secrets.ts";
import { fake, store, tmp } from "./helpers.ts";

function get(port: number, path: string, headers: Record<string, string> = {}, method = "GET", body?: string): Promise<{ status: number; body: string; headers: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const r = request({ host: "127.0.0.1", port, path, method, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => resolve({ status: res.statusCode!, body: b, headers: res.headers }));
    });
    r.on("error", reject);
    if (body) r.write(body);
    r.end();
  });
}

test("the dashboard serves on 127.0.0.1, and only to requests addressed there", async () => {
  const env = { JARVIS_HOME: tmp() };
  const s = store();
  s.appendSpan({ start: new Date(Date.now() - 600_000).toISOString(), end: new Date().toISOString(), app: "TextEdit", idle: false });
  const d = await startDashboard({ store: s, platform: fake(), secrets: new MemorySecrets(), port: 0, env, tools: tools() });
  try {
    const home = await get(d.port, "/");
    assert.equal(home.status, 200);
    assert.match(home.body, /TextEdit/);
    assert.match(home.body, /Bring Jarvis to your business/);
    assert.match(home.body, /Plan a team workflow/);
    assert.match(home.body, /utm_source=jarvis&utm_medium=product&utm_campaign=parallax"/);
    assert.match(home.body, /https:\/\/ferratalabs\.ai\/contact\//);
    assert.ok(!/—/.test(home.body), "no em dashes");
    assert.equal((await get(d.port, "/", { host: "evil.example" })).status, 403);
    const csv = await get(d.port, "/export.csv");
    assert.match(String(csv.headers["content-type"]), /text\/csv/);
    assert.match(csv.body, /TextEdit/);
    assert.equal((await get(d.port, "/onboarding")).status, 403, "setup needs the token");
    const ob = await get(d.port, `/onboarding?t=${d.token}`);
    assert.equal(ob.status, 200);
    for (const t of ["Which AI should Jarvis use?", "What Jarvis sends", "Let Jarvis see and use your screen", "You're set", "1 of 4"]) assert.ok(ob.body.includes(t), t);
    assert.match(ob.body, /Anthropic does not offer Claude sign-in to other apps/);
    // Step 1, outside "How this works", uses none of the technical words.
    const step1 = ob.body.slice(ob.body.indexOf('<section data-step="1">'), ob.body.indexOf('<details class="how">'));
    for (const w of ["MCP", "provider", "token", "compatible"]) assert.ok(!new RegExp(`\\b${w}\\b`, "i").test(step1.replace(/<[^>]+>/g, " ")), w);
    assert.equal((await get(d.port, "/fonts/../../etc/passwd")).status, 404);
    const fav = await get(d.port, "/favicon.svg");
    assert.match(String(fav.headers["content-type"]), /image\/svg\+xml/);
    assert.match(fav.body, /M9 2 H12 V5/);
    assert.match(home.body, /rel="icon" href="\/favicon.svg"/);
  } finally { d.server.close(); }
});

test("saving settings needs the token and the disclosure; the key goes to the keychain only", async () => {
  const env = { JARVIS_HOME: tmp() };
  const secrets = new MemorySecrets();
  const d = await startDashboard({ store: store(), platform: fake(), secrets, port: 0, env, tools: tools() });
  try {
    const body = JSON.stringify({ provider: "anthropic", model: "claude-opus-5-5", key: "sk-ant-test-1234567890", accept: true, watch: true, speech: "none" });
    assert.equal((await get(d.port, "/api/setup", { "content-type": "application/json" }, "POST", body)).status, 403);
    assert.equal((await get(d.port, "/api/setup", { "x-jarvis-token": d.token, origin: "http://evil.example" }, "POST", body)).status, 403);
    const noAccept = await get(d.port, "/api/setup", { "x-jarvis-token": d.token }, "POST", JSON.stringify({ provider: "anthropic", accept: false }));
    assert.equal(noAccept.status, 400);
    const ok = await get(d.port, "/api/setup", { "x-jarvis-token": d.token, origin: `http://127.0.0.1:${d.port}` }, "POST", body);
    assert.equal(ok.status, 200);
    assert.equal(await secrets.get("anthropic"), "sk-ant-test-1234567890");
    const { readFileSync } = await import("node:fs");
    const cfg = readFileSync(`${env.JARVIS_HOME}/config.json`, "utf8");
    assert.ok(!cfg.includes("sk-ant-test"), "the key is never in the config file");
    assert.match(cfg, /"anthropic\|api\.anthropic\.com"/);
  } finally { d.server.close(); }
});

test("host check", () => {
  assert.ok(allowedHost("127.0.0.1:4747", 4747));
  assert.ok(allowedHost("localhost:4747", 4747));
  assert.ok(!allowedHost("127.0.0.1.evil.example:4747", 4747));
  assert.ok(!allowedHost(undefined, 4747));
});

test("codex sign-in and Connect: token needed, the tools are what run, codex needs a sign-in to save", async () => {
  const env = { JARVIS_HOME: tmp() };
  const t = tools(false);
  const d = await startDashboard({ store: store(), platform: fake(), secrets: new MemorySecrets(), port: 0, env, tools: t });
  try {
    assert.equal((await get(d.port, "/api/codex/status")).status, 403);
    const st = JSON.parse((await get(d.port, "/api/codex/status", { "x-jarvis-token": d.token })).body);
    assert.equal(st.signedIn, false);
    assert.equal((await get(d.port, "/api/codex/login", { "x-jarvis-token": d.token }, "POST", "{}")).status, 200);
    const save = await get(d.port, "/api/setup", { "x-jarvis-token": d.token }, "POST", JSON.stringify({ provider: "codex", accept: true }));
    assert.equal(save.status, 400);
    assert.match(JSON.parse(save.body).error, /Sign in with ChatGPT first/);
    const plan = JSON.parse((await get(d.port, "/api/connect/plan?live=1", { "x-jarvis-token": d.token })).body);
    assert.equal(plan.plans[0].shows, "codex mcp add jarvis -- /A mcp");
    assert.equal((await get(d.port, "/api/connect", {}, "POST", JSON.stringify({ target: "codex" }))).status, 403);
    assert.equal(t.connected.length, 0, "nothing connects without the token");
    assert.equal((await get(d.port, "/api/connect", { "x-jarvis-token": d.token }, "POST", JSON.stringify({ target: "codex", live: true }))).status, 200);
    assert.deepEqual(t.connected, ["codex"]);
  } finally { d.server.close(); }
  const t2 = tools(true);
  const d2 = await startDashboard({ store: store(), platform: fake(), secrets: new MemorySecrets(), port: 0, env, tools: t2 });
  try {
    let setup = false;
    const ok = await get(d2.port, "/api/setup", { "x-jarvis-token": d2.token }, "POST", JSON.stringify({ provider: "codex", model: "", accept: true }));
    assert.equal(ok.status, 200);
    void setup;
  } finally { d2.server.close(); }
});

test("the flow's endpoints: step memory, permissions, mode, Dock, first request, open", async () => {
  const env = { JARVIS_HOME: tmp() };
  const asked: string[] = [], opened: string[] = [], modes: string[] = [];
  const p = fake();
  const requested: string[] = [];
  (p as unknown as { requestPermission: (w: string) => Promise<void> }).requestPermission = async (w) => { requested.push(w); };
  const d = await startDashboard({ store: store(), platform: p, secrets: new MemorySecrets(), port: 0, env, tools: tools(true),
    onAsk: async (t) => { asked.push(t); return { ok: true }; }, onOpen: (w) => opened.push(w), onMode: (m) => modes.push(m) });
  const T = { "x-jarvis-token": d.token };
  try {
    assert.equal((await get(d.port, "/api/permissions")).status, 403);
    const pm = JSON.parse((await get(d.port, "/api/permissions", T)).body);
    assert.deepEqual([pm.screen, pm.accessibility, pm.restarts], [true, true, 0]);
    assert.deepEqual(pm.fix, ["tccutil reset ScreenCapture ai.ferratalabs.jarvis", "tccutil reset Accessibility ai.ferratalabs.jarvis"]);
    assert.equal((await get(d.port, "/api/permissions/request", T, "POST", JSON.stringify({ what: "screen" }))).status, 200);
    assert.deepEqual(requested, ["screen"]);
    await get(d.port, "/api/setup/step", T, "POST", JSON.stringify({ step: 3 }));
    const { readFileSync } = await import("node:fs");
    assert.equal(JSON.parse(readFileSync(`${env.JARVIS_HOME}/config.json`, "utf8")).setupStep, 3);
    assert.match((await get(d.port, `/onboarding?t=${d.token}`)).body, /step:3/);
    assert.match((await get(d.port, `/onboarding?t=${d.token}&step=4&icon=0`)).body, /hidden behind the camera notch/);
    await get(d.port, "/api/mode", T, "POST", JSON.stringify({ mode: "drive" }));
    assert.deepEqual(modes, ["drive"]);
    await get(d.port, "/api/dock", T, "POST", JSON.stringify({ on: true }));
    assert.equal(JSON.parse(readFileSync(`${env.JARVIS_HOME}/config.json`, "utf8")).showInDock, true);
    assert.equal((await get(d.port, "/api/ask", T, "POST", JSON.stringify({ text: "open TextEdit" }))).status, 200);
    assert.deepEqual(asked, ["open TextEdit"]);
    assert.equal((await get(d.port, "/api/ask", {}, "POST", JSON.stringify({ text: "x" }))).status, 403);
    await get(d.port, "/api/open", T, "POST", JSON.stringify({ what: "setup" }));
    assert.deepEqual(opened, ["setup"]);
    const saved = await get(d.port, "/api/setup", T, "POST", JSON.stringify({ choice: "chatgpt", provider: "codex", accept: true, watch: true }));
    assert.equal(saved.status, 200);
    const c = JSON.parse(readFileSync(`${env.JARVIS_HOME}/config.json`, "utf8"));
    assert.equal(c.setupChoice, "chatgpt");
    assert.equal(c.provider, "codex");
    assert.equal(c.onboarded, true);
  } finally { d.server.close(); }
});
