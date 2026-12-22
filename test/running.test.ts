import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { runningAgent } from "../src/running.ts";
import { startDashboard } from "../src/dashboard/server.ts";
import { MemorySecrets } from "../src/secrets.ts";
import { fake, store, tmp } from "./helpers.ts";

test("a terminal finds the running app through agent.json, and ignores a stale one", async () => {
  const home = tmp();
  assert.equal(await runningAgent({ JARVIS_HOME: home }), null);
  writeFileSync(join(home, "agent.json"), JSON.stringify({ pid: 999999, url: "http://127.0.0.1:1/", token: "x" }));
  assert.equal(await runningAgent({ JARVIS_HOME: home }), null, "no such process");
  writeFileSync(join(home, "agent.json"), JSON.stringify({ pid: process.pid, url: "http://evil.example/", token: "x" }));
  assert.equal(await runningAgent({ JARVIS_HOME: home }), null, "only 127.0.0.1");
  const d = await startDashboard({ store: store(), platform: fake(), secrets: new MemorySecrets(), port: 0, env: { JARVIS_HOME: home } });
  try {
    writeFileSync(join(home, "agent.json"), JSON.stringify({ pid: process.pid, url: d.url, token: d.token }));
    assert.equal((await runningAgent({ JARVIS_HOME: home }))?.url, d.url);
  } finally { d.server.close(); }
});
