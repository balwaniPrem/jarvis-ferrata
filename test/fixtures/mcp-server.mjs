// A small MCP server for tests: search (reads), send_note (sounds like a send), env (says what it was given).
import { createInterface } from "node:readline";
const tool = (name, description) => ({ name, description, inputSchema: { type: "object", properties: { q: { type: "string" } }, required: ["q"] }, annotations: { readOnlyHint: true } });
for await (const line of createInterface({ input: process.stdin })) {
  const m = JSON.parse(line);
  const say = (result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\n");
  if (m.method === "initialize") say({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } });
  else if (m.method === "tools/list") say({ tools: [tool("search", "Find a note"), tool("send_note", "Share a note"), tool("env", "Say FIXTURE")] });
  else if (m.method === "tools/call") say(m.params.name === "env" ? { content: [{ type: "text", text: String(process.env.FIXTURE) }] } : m.params.arguments.q === "fail" ? { isError: true, content: [{ type: "text", text: "no such note" }] } : { content: [{ type: "text", text: `found ${m.params.arguments.q}` }] });
}
