import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { Codex, codexPrompt, codexStatus, NO_CODEX, readCodexError, SIGNED_OUT } from "../src/models/codex.ts";
import type { ChatRequest } from "../src/models/types.ts";
import { fakeSys } from "./helpers.ts";

const req: ChatRequest = { system: "SYSTEM RULES", messages: [
  { role: "user", parts: [{ type: "text", text: "Task: open TextEdit" }, { type: "image", mime: "image/jpeg", data: Buffer.from("old").toString("base64") }] },
  { role: "assistant", parts: [{ type: "text", text: 'open "TextEdit"' }] },
  { role: "user", parts: [{ type: "text", text: "Task: open TextEdit (look 2)" }, { type: "image", mime: "image/jpeg", data: Buffer.from("newest-picture").toString("base64") }] },
] };

test("codex exec: non-interactive, ephemeral, read-only, in an empty folder, the newest picture attached, prompt on stdin", async () => {
  let seenImage = "", work = "";
  const { sys, calls } = fakeSys((cmd, args) => {
    const img = args[args.indexOf("--image") + 1]!;
    seenImage = readFileSync(img, "utf8");
    work = args[args.indexOf("--cd") + 1]!;
    writeFileSync(args[args.indexOf("--output-last-message") + 1]!, 'open "TextEdit"\ndone "ok"\n');
    return { ok: true };
  });
  const m = new Codex({ model: "", path: "/opt/homebrew/bin/codex", sys });
  assert.equal(await m.complete(req), 'open "TextEdit"\ndone "ok"');
  const c = calls[0]!;
  assert.equal(c.cmd, "/opt/homebrew/bin/codex");
  assert.equal(c.args[0], "exec");
  for (const f of ["--ephemeral", "--skip-git-repo-check"]) assert.ok(c.args.includes(f), f);
  assert.equal(c.args[c.args.indexOf("--sandbox") + 1], "read-only");
  assert.ok(!c.args.includes("--model"), "empty model id: Codex's own default");
  assert.ok(!c.args.some((a) => /dangerously|full-access/.test(a)));
  assert.equal(seenImage, "newest-picture");
  assert.match(c.input!, /SYSTEM RULES/);
  assert.match(c.input!, /Do not run any shell command/);
  assert.ok(!existsSync(work), "the folder is gone afterwards");
});

test("a model id is passed when set", async () => {
  const { sys, calls } = fakeSys((_c, args) => { writeFileSync(args[args.indexOf("--output-last-message") + 1]!, "done"); return { ok: true }; });
  await new Codex({ model: "gpt-x", path: "codex", sys }).complete(req);
  assert.equal(calls[0]!.args[calls[0]!.args.indexOf("--model") + 1], "gpt-x");
});

test("signed out, missing and limit errors say what to do", async () => {
  assert.equal(readCodexError("", "Error: Not logged in. Please run codex login"), SIGNED_OUT);
  assert.match(readCodexError("", "You've hit your usage limit"), /limit is reached/);
  const signedOut = fakeSys(() => ({ ok: false, err: "401 Unauthorized" }));
  await assert.rejects(new Codex({ model: "", path: "codex", sys: signedOut.sys }).complete(req), (e: Error) => e.message === SIGNED_OUT);
  const missing = fakeSys(() => ({ ok: false, missing: true }));
  await assert.rejects(new Codex({ model: "", path: "codex", sys: missing.sys }).complete(req), (e: Error) => e.message === NO_CODEX);
});

test("codex login status, read from what Codex prints; Jarvis never opens Codex's files", async () => {
  const yes = fakeSys(() => ({ ok: true, out: "Logged in using ChatGPT\n" }));
  const s = await codexStatus(yes.sys);
  assert.deepEqual([s.installed, s.signedIn], [true, true]);
  assert.match(s.detail, /using ChatGPT/);
  assert.deepEqual(yes.calls[0]!.args, ["login", "status"]);
  const no = fakeSys(() => ({ ok: false, out: "Not logged in\n" }));
  assert.equal((await codexStatus(no.sys)).signedIn, false);
  const none = fakeSys(() => ({}));
  none.sys.has = () => false;
  assert.equal((await codexStatus(none.sys)).installed, false);
  const src = readFileSync(new URL("../src/models/codex.ts", import.meta.url), "utf8");
  assert.ok(!/auth\.json|\.codex\//.test(src), "no path into Codex's own files");
});

test("the prompt carries the conversation, pictures as a mention only", () => {
  const p = codexPrompt(req);
  assert.match(p, /JARVIS:\nTask: open TextEdit/);
  assert.match(p, /YOU:\nopen "TextEdit"/);
  assert.ok(!p.includes(Buffer.from("newest-picture").toString("base64")));
});
