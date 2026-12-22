/**
 * Nothing Jarvis presses stays pressed. Every key and mouse button is released in the step that pressed it (down and
 * up are paired in one helper call, with a finally-path there). This file covers the ways out that skip a step's end:
 * a stop, Esc twice, an error, a signal, an uncaught exception, an unhandled rejection and the process exiting. Each one
 * lets go of every modifier, key and mouse button, from a private state, with key-ups and button-ups only.
 *
 * The helper adds its own watchdog: if the agent that called it is gone, it releases everything and exits.
 */
import type { Platform } from "../platform/types.ts";

export type ReleaseLog = (line: string) => void;

const SIGNALS = ["SIGTERM", "SIGINT", "SIGHUP"] as const;
type Sig = (typeof SIGNALS)[number];
const CODES: Record<Sig, number> = { SIGTERM: 15, SIGINT: 2, SIGHUP: 1 };

/**
 * Release everything on every way this process can end. `signals` lists the ones that end it here (a command line
 * that uses Ctrl-C to stop a task gently leaves SIGINT out: the task's own end releases). Returns an uninstaller.
 */
export function installReleaseOnExit(platform: Platform, o: { log?: ReleaseLog; signals?: readonly Sig[]; exit?: (code: number) => void } = {}): () => void {
  const log = o.log ?? (() => {});
  const exit = o.exit ?? ((code: number) => process.exit(code));
  let released = false;
  const release = (why: string) => {
    log(`release-all: ${why}`);
    try { platform.releaseAllSync(why); } catch { /* on the way out, nothing more can be done */ }
    released = true;
  };
  const handlers: [string, (...a: unknown[]) => void][] = [];
  for (const sig of o.signals ?? SIGNALS) {
    handlers.push([sig, () => { release(sig); exit(128 + CODES[sig]); }]);
  }
  handlers.push(["uncaughtException", (e) => { release(`uncaught error: ${(e as Error)?.message ?? e}`); exit(1); }]);
  handlers.push(["unhandledRejection", (e) => { release(`unhandled rejection: ${(e as Error)?.message ?? e}`); exit(1); }]);
  // A normal exit too, unless a handler above already let go on the way here.
  handlers.push(["exit", () => { if (!released) release("exit"); }]);
  for (const [ev, h] of handlers) process.on(ev as NodeJS.Signals, h as () => void);
  return () => { for (const [ev, h] of handlers) process.off(ev as NodeJS.Signals, h as () => void); };
}

/** Release, best effort, without ever throwing: a failed release must not hide the error that called for it. */
export async function releaseQuietly(platform: Platform, why: string): Promise<void> {
  try { await platform.releaseAll(why); } catch { /* the helper's watchdog is the last line */ }
}
