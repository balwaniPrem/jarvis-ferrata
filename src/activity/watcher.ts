/**
 * The activity watcher: every few seconds it asks which application is in front, the site's domain in a supported
 * browser, and how long since the last input. Consecutive samples of the same thing become one span; a span is
 * written when what is in front changes, when the person goes idle or comes back, after a gap (sleep), and at least
 * about once a minute so the dashboard is current (an active span only up to where it can no longer turn out to have
 * been idle). Idle starts where the input stopped.
 *
 * It never asks for a window's title, what is typed or the clipboard: the Platform interface cannot give them.
 */
import type { Platform } from "../platform/types.ts";
import type { Policy } from "../policy.ts";
import { appIn } from "../policy.ts";
import type { Span, Store } from "./store.ts";

export const SAMPLE_MS = 5_000;
export const GAP_MS = 60_000;
export const FLUSH_MS = 60_000;

type Open = { app: string; domain: string | null; idle: boolean; private: boolean; start: number; last: number };

export class ActivityWatcher {
  private open: Open | null = null;
  private lastSample: number | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy = false;
  private readonly platform: Platform;
  private readonly store: Store;
  private readonly policy: Policy;
  private readonly now: () => number;

  constructor(platform: Platform, store: Store, policy: Policy, now: () => number = Date.now) {
    this.platform = platform; this.store = store; this.policy = policy; this.now = now;
  }

  start(intervalMs = SAMPLE_MS) {
    if (this.timer) return;
    void this.sample();
    this.timer = setInterval(() => void this.sample(), intervalMs);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.open) this.close(this.open, this.now());
    this.open = null;
    this.lastSample = null;
  }

  get running() { return this.timer !== null; }

  async sample(): Promise<void> {
    if (this.busy || !this.policy.activity.enabled) return;
    this.busy = true;
    try { await this.sampleOnce(); } finally { this.busy = false; }
  }

  private async sampleOnce() {
    const now = this.now();
    if (this.lastSample !== null && now - this.lastSample > GAP_MS && this.open) {
      // The computer slept or the program was paused: the span ends where it was last seen.
      this.close(this.open, this.open.last);
      this.open = null;
    }
    this.lastSample = now;
    const idleFor = await this.platform.idleSeconds();
    const front = await this.platform.foreground();
    if (!front?.app) {
      if (this.open) { this.close(this.open, now); this.open = null; }
      return;
    }
    const excluded = appIn(front.app, this.policy.activity.excludeApps);
    const app = excluded ? "Other app" : front.app;
    const isPrivate = front.privateWindow === true;
    const domain = !excluded && !isPrivate && this.policy.activity.sites ? front.domain ?? null : null;
    const idle = idleFor >= this.policy.activity.idleAfterSeconds;

    if (this.open && idle && !this.open.idle) {
      // Idle began when the input stopped, not when it was noticed.
      const since = Math.max(this.open.start, now - idleFor * 1000);
      this.close(this.open, since);
      this.open = { app, domain, idle: true, private: isPrivate, start: since, last: now };
      return;
    }
    const same = this.open && this.open.app === app && this.open.domain === domain && this.open.idle === idle && this.open.private === isPrivate;
    if (same) {
      this.open!.last = now;
      // Written at least once a minute, but only up to the point that can no longer turn out to have been idle.
      const cut = now - this.policy.activity.idleAfterSeconds * 1000 - SAMPLE_MS;
      if (!this.open!.idle && cut - this.open!.start >= FLUSH_MS) {
        this.close(this.open!, cut);
        this.open = { ...this.open!, start: cut, last: now };
      } else if (this.open!.idle && now - this.open!.start >= FLUSH_MS) {
        this.close(this.open!, now);
        this.open = { ...this.open!, start: now, last: now };
      }
      return;
    }
    let start = now;
    if (this.open) {
      // Coming back from idle: the idle span ends when input returned.
      const end = this.open.idle && !idle ? Math.max(this.open.start, now - idleFor * 1000) : now;
      this.close(this.open, end);
      start = end;
    }
    this.open = { app, domain, idle, private: isPrivate, start, last: now };
  }

  private close(o: Open, at: number) {
    if (at - o.start < 1000) return;
    const s: Span = { start: new Date(o.start).toISOString(), end: new Date(at).toISOString(), app: o.app, idle: o.idle };
    if (o.domain) s.domain = o.domain;
    if (o.private) s.private = true;
    this.store.appendSpan(s);
  }
}
