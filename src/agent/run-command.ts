/**
 * Run a command from the allow list, after the gate allowed it. The program is called directly with its fixed
 * arguments and the checked extra ones: never a shell, so nothing in an argument is interpreted. A leading `~/` in a
 * fixed argument means the person's home folder. Output is cut to 4 KB.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import type { AllowedCommand } from "../policy.ts";
import { realRun, type Ran } from "../platform/run.ts";

export function expandArgs(cmd: AllowedCommand, extra: readonly string[]): string[] {
  return [...cmd.args.map((a) => (a === "~" ? homedir() : a.startsWith("~/") ? join(homedir(), a.slice(2)) : a)), ...extra];
}

export async function runAllowed(cmd: AllowedCommand, extra: readonly string[], run: (c: string, a: string[], o: { timeoutMs: number }) => Promise<Ran> = realRun): Promise<{ ok: boolean; output: string }> {
  const r = await run(cmd.program, expandArgs(cmd, extra), { timeoutMs: (cmd.timeoutSeconds ?? 20) * 1000 });
  const text = (r.out + (r.err ? `\n${r.err}` : "")).trim();
  const output = text.length > 4096 ? `${text.slice(0, 4096)}\n(cut at 4 KB)` : text;
  if (r.missing) return { ok: false, output: `${cmd.program} is not on this computer.` };
  return { ok: r.ok, output };
}
