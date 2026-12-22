import { test } from "node:test";
import assert from "node:assert/strict";
import { eventTurn, listRecordings, readRecording, startRecording, taskFromRecording } from "../src/teach/teach.ts";
import { runTask } from "../src/agent/loop.ts";
import { Demo } from "../src/models/demo.ts";
import { fake, policy, store } from "./helpers.ts";

test("typed text is never recorded unless capture is on, and never from a password field", () => {
  assert.equal(eventTurn({ t: "typed", chars: 5, text: "hello", app: "Mail", secure: false }, false)!.detail.text, undefined);
  assert.equal(eventTurn({ t: "typed", chars: 5, text: "hello", app: "Mail", secure: false }, true)!.detail.text, "hello");
  const pw = eventTurn({ t: "typed", chars: 8, text: "hunter22", app: "Mail", secure: true }, true)!;
  assert.equal(pw.detail.text, undefined);
  assert.ok(!JSON.stringify(pw).includes("hunter22"));
});

test("record a task as person turns, then replay it with new inputs through the gate", async () => {
  const p = fake(), s = store();
  const rec = await startRecording("note", p, s, { captureText: false });
  p.emit({ t: "app", app: "TextEdit" });
  p.emit({ t: "click", x: 1, y: 1, button: "left", app: "TextEdit", element: { role: "AXButton", label: "Bold" } });
  p.emit({ t: "typed", chars: 11, text: "should-not-be-kept", app: "TextEdit", secure: false });
  p.emit({ t: "shortcut", combo: "cmd+s", app: "TextEdit" });
  p.emit({ t: "stop" });
  assert.ok((await rec.done) > 4);
  const turns = readRecording(s, "note");
  assert.ok(turns.every((t) => t.actor === "person"));
  assert.ok(!JSON.stringify(turns).includes("should-not-be-kept"));
  assert.equal(listRecordings(s)[0]!.name, "note");

  const { task, missing } = taskFromRecording(turns, ["Dear Sam"]);
  assert.equal(missing, 0);
  assert.equal(task, 'open TextEdit, then click Bold, then type "Dear Sam", then press cmd+s');
  const r = await runTask({ task, mode: "drive", model: new Demo(), platform: p, policy: policy(), store: s, ask: async () => true });
  assert.equal(r.status, "finished");
  assert.deepEqual(p.actions.map((a) => a.op), ["open", "click", "type", "key"]);
  assert.deepEqual(p.actions[2]!.args, ["Dear Sam"]);
});

test("a typed step with nothing recorded and no new input asks", () => {
  const t = taskFromRecording([{ seq: 1, at: "", kind: "typed", summary: "Typed 3 characters", detail: { chars: 3 }, actor: "person" }], []);
  assert.equal(t.missing, 1);
  assert.match(t.task, /ask what to type/);
});

test("recording names are checked and never overwrite", async () => {
  const p = fake(), s = store();
  await assert.rejects(startRecording("../x", p, s, { captureText: false }), /lowercase/);
  const r = await startRecording("a", p, s, { captureText: false });
  r.stop();
  await assert.rejects(startRecording("a", p, s, { captureText: false }), /already exists/);
});
