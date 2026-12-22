import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/activity/store.ts";
import { defaultPolicy, type Policy } from "../src/policy.ts";
import { FakePlatform } from "../src/platform/fake.ts";
import type { Ran, Sys } from "../src/platform/run.ts";

export const tmp = () => mkdtempSync(join(tmpdir(), "jarvis-test-"));
export const store = () => new Store(tmp());
export const policy = (over: Partial<Policy> = {}): Policy => ({ ...defaultPolicy(), ...over });
export const fake = () => new FakePlatform();

/** A Sys that answers from a table and records every call. Nothing real runs. */
export function fakeSys(answer: (cmd: string, args: string[], input?: string) => Partial<Ran>) {
  const calls: { cmd: string; args: string[]; input?: string }[] = [];
  const sys: Sys = {
    env: {},
    has: () => true,
    run: async (cmd, args, opts) => {
      const input = opts?.input === undefined ? undefined : String(opts.input);
      calls.push({ cmd, args, input });
      const a = answer(cmd, args, input);
      const out = a.out ?? "";
      return { ok: a.ok ?? true, out, bytes: Buffer.from(out), err: a.err ?? "", missing: a.missing ?? false };
    },
  };
  return { sys, calls };
}
