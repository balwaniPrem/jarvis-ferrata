import { test } from "node:test";
import assert from "node:assert/strict";
import { voiceControl } from "../src/voice/controls.ts";

test("general speech and generic yes cannot approve actions", () => {
  for (const t of ["Jarvis, stop!", "Cancel that.", "hey Jarvis stop now", "Never mind"]) assert.equal(voiceControl(t), "stop");
  assert.equal(voiceControl("not now"), "deny");
  assert.equal(voiceControl("say that again"), "repeat");
  for (const t of ["yes", "allow once", "type stop", "stop the chart at June"]) assert.equal(voiceControl(t), "request");
});

test("only exact confirmation phrases match", () => {
  for (const t of ["Jarvis, confirm.", "Resume", "Go ahead!"]) assert.equal(voiceControl(t), "confirm");
  for (const t of ["please do not confirm", "type confirm", "confirm all"]) assert.equal(voiceControl(t), "request");
});
