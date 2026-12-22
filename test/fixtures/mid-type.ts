/**
 * A Jarvis task typing slowly into the fake event sink (JARVIS_FAKE_SINK), with release-on-exit installed exactly as the
 * agent installs it. The safety test kills this process part way through typing and reads the sink.
 *   MID_TYPE_THROW=1  an uncaught error is thrown while typing instead
 *   MID_TYPE_REJECT=1 an unhandled rejection happens while typing instead
 */
import { runTask } from "../../src/agent/loop.ts";
import { installReleaseOnExit } from "../../src/agent/release.ts";
import { FakePlatform } from "../../src/platform/fake.ts";
import type { ChatRequest, Model } from "../../src/models/types.ts";
import { policy, store } from "../helpers.ts";

class Typist implements Model {
  readonly provider = "demo" as const;
  readonly model = "typist";
  readonly host = null;
  async complete(_r: ChatRequest) { return 'type "the quick brown fox jumps over the lazy dog, many times over" in "TextEdit"'; }
}

const p = new FakePlatform();
p.typeDelayMs = 40;
installReleaseOnExit(p);
let keys = 0;
p.afterAction = (a) => {
  if (a.op !== "key-down") return;
  keys++;
  if (keys === 5 && process.env.MID_TYPE_THROW === "1") setTimeout(() => { throw new Error("boom while typing"); }, 0);
  if (keys === 5 && process.env.MID_TYPE_REJECT === "1") void Promise.reject(new Error("rejected while typing"));
};
await runTask({ task: "type a long line", mode: "drive", model: new Typist(), platform: p, policy: policy(), store: store(), ask: async () => true, sleep: async () => {} });
