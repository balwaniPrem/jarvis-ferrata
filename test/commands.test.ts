import { test } from "node:test";
import assert from "node:assert/strict";
import { describe, parse, parseLine, tokens } from "../src/agent/commands.ts";

test("tokens keep quoted JSON strings whole", () => {
  assert.deepEqual(tokens('type "hello \\"you\\" there"'), ["type", 'hello "you" there']);
  assert.equal(tokens('type "unclosed'), null);
});

test("each command parses", () => {
  assert.deepEqual(parseLine("click 10 20"), { op: "click", target: { kind: "xy", x: 10, y: 20 }, button: "left", count: 1 });
  assert.deepEqual(parseLine("click #3 double"), { op: "click", target: { kind: "element", id: 3 }, button: "left", count: 2 });
  assert.deepEqual(parseLine("click #3 right"), { op: "click", target: { kind: "element", id: 3 }, button: "right", count: 1 });
  assert.deepEqual(parseLine('type "a\\nb"'), { op: "type", text: "a\nb" });
  assert.deepEqual(parseLine("press CMD+S"), { op: "press", combo: "cmd+s" });
  assert.deepEqual(parseLine("scroll down"), { op: "scroll", direction: "down", amount: 5 });
  assert.deepEqual(parseLine('open "TextEdit"'), { op: "open", app: "TextEdit" });
  assert.deepEqual(parseLine("run date"), { op: "run", name: "date", args: [] });
  assert.deepEqual(parseLine("wait 99"), { op: "wait", seconds: 10 });
  assert.deepEqual(parseLine('point #2 "here"'), { op: "point", target: { kind: "element", id: 2 }, text: "here" });
  assert.deepEqual(parseLine('done "ok"'), { op: "done", text: "ok" });
});

test("anything else is ignored with a reason, never run", () => {
  const p = parse("Sure! Here is my plan:\nrm -rf /\nclick 1 2\n```\nbash -c 'x'");
  assert.equal(p.commands.length, 1);
  assert.equal(p.ignored.length, 3);
  assert.match(p.ignored[1]!.why, /not a command/);
});

test("nothing after done or ask is read", () => {
  const p = parse('ask "which one?"\nclick 1 1');
  assert.deepEqual(p.commands.map((c) => c.op), ["ask"]);
});

test("typed text is described by its length only", () => {
  assert.equal(describe({ op: "type", text: "secret" }), "type 6 characters");
  assert.equal(describe({ op: "type", text: "x" }, { showText: true }), 'type "x"');
});

test("run needs a name from the allow list shape, not a shell line", () => {
  assert.ok("why" in parseLine("run /bin/sh -c ls"));
  assert.ok("why" in parseLine("press cmd+s; rm"));
});
