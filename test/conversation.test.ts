import { test } from "node:test";
import assert from "node:assert/strict";
import { Conversation } from "../src/agent/conversation.ts";

const model = { provider: "compatible", host: "localhost", model: "chart" } as const;

test("follow-ups retain the chart goal across edits but expire and isolate providers", () => {
  const c = new Conversation();
  assert.equal(c.begin(model, 0), undefined);
  c.remember("Chart quarterly revenue", "Created", 1);
  for (let i = 0; i < 6; i++) c.remember("edit " + i, "ok", 2);
  assert.match(c.begin(model, 3)!, /quarterly revenue/);
  assert.equal(c.begin({ ...model, host: "other" }, 4), undefined);
  assert.equal(c.begin(model, 5), undefined);
  c.remember("private", "ok", 6);
  assert.equal(c.begin(model, 900006), undefined);
  c.remember("private", "ok", 900007);
  assert.equal(c.begin({ ...model, model: "other" }, 900008), undefined);
});

test("history is bounded and drops whole oldest turns", () => {
  const c = new Conversation();
  c.begin(model);
  for (let i = 0; i < 20; i++) c.remember("turn-" + i, "x".repeat(3000));
  const history = c.begin(model)!;
  assert.ok(history.length < 12300);
  assert.doesNotMatch(history, /turn-0/);
  assert.match(history, /turn-19/);
});

test("the next request includes the latest corrections and clarification answers", () => {
  const c = new Conversation();
  c.begin(model);
  c.remember("Chart revenue", "Chart updated", Date.now(), ["January", "Use blue instead"]);
  const next = c.begin(model)!;
  assert.match(next, /January/);
  assert.match(next, /Use blue instead/);
});
