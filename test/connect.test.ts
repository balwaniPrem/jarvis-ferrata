import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { cliArgs, connect, connectDesktop, desktopConfigPath, plan } from "../src/connect.ts";
import { fakeSys, tmp } from "./helpers.ts";

test("the commands follow each CLI's own syntax", () => {
  assert.deepEqual(cliArgs("claude-code", "/A/jarvis-cli", true), ["mcp", "add", "--scope", "user", "jarvis", "--", "/A/jarvis-cli", "mcp", "--live"]);
  assert.deepEqual(cliArgs("codex", "/A/jarvis-cli", false), ["mcp", "add", "jarvis", "--", "/A/jarvis-cli", "mcp"]);
});

test("Claude Desktop: merged, everything else kept, a backup first", () => {
  const home = tmp();
  const file = desktopConfigPath(home);
  mkdirSync(dirname(file), { recursive: true });
  const before = { mcpServers: { other: { command: "/x" } }, preferences: { a: 1 } };
  writeFileSync(file, JSON.stringify(before));
  const r = connectDesktop("/A/jarvis-cli", true, home, new Date("2026-12-19T12:00:00Z"));
  assert.equal(r.ok, true);
  const after = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual(after.mcpServers.other, { command: "/x" });
  assert.deepEqual(after.preferences, { a: 1 });
  assert.deepEqual(after.mcpServers.jarvis, { command: "/A/jarvis-cli", args: ["mcp", "--live"] });
  assert.deepEqual(JSON.parse(readFileSync(r.backup!, "utf8")), before);
  assert.equal(connectDesktop("/A/jarvis-cli", true, home).ok, false, "never overwrites an existing jarvis entry");
});

test("Claude Desktop: a file that is not valid JSON is never touched", () => {
  const home = tmp();
  const file = desktopConfigPath(home);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, "{ broken");
  const r = connectDesktop("/A/jarvis-cli", false, home);
  assert.equal(r.ok, false);
  assert.equal(readFileSync(file, "utf8"), "{ broken");
  assert.equal(readdirSync(dirname(file)).length, 1, "no backup, no temp file");
  assert.equal(connectDesktop("/A/j", false, tmp()).ok, false, "not installed");
});

test("plan shows each command and runs nothing but `mcp get`", async () => {
  const { sys, calls } = fakeSys((_c, args) => ({ ok: args[1] === "get" && false }));
  const p = await plan({ jarvis: "/A/jarvis-cli", live: false, sys, home: tmp() });
  assert.deepEqual(p.map((x) => x.target), ["claude-code", "codex", "claude-desktop"]);
  // The program's own path uses this system's separator (and is quoted on Windows), so only its name is checked.
  assert.match(p[0]!.shows, /claude'? mcp add --scope user jarvis -- \/A\/jarvis-cli mcp$/);
  assert.ok(calls.every((c) => c.args[0] === "mcp" && c.args[1] === "get"));
  assert.equal(p[2]!.available, false);
});

test("connect runs the shown command", async () => {
  const { sys, calls } = fakeSys(() => ({ ok: true }));
  const r = await connect("codex", { jarvis: "/A/jarvis-cli", live: true, sys });
  assert.equal(r.ok, true);
  assert.deepEqual(calls[0]!.args, ["mcp", "add", "jarvis", "--", "/A/jarvis-cli", "mcp", "--live"]);
});
