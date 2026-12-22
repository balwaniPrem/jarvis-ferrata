/**
 * "Sign in with ChatGPT": Jarvis's model runs through the Codex CLI from OpenAI, under the person's own ChatGPT sign-in.
 *
 *   sign in      `codex login` (Codex opens the browser for the person's own ChatGPT sign-in)
 *   check        `codex login status`
 *   each step    `codex exec --ephemeral --skip-git-repo-check --sandbox read-only --color never --cd <empty folder>
 *                 --image <picture> --output-last-message <file> [--model <id>]`, with the prompt on standard input
 *
 * Codex keeps its own sign-in. Jarvis never reads, copies or stores Codex's token files: it only runs the `codex`
 * program and reads what it prints. Each run is ephemeral (Codex keeps no session), in a fresh empty folder, with
 * Codex's read-only sandbox, and Codex is told to answer with Jarvis's commands and to run nothing itself. Jarvis's
 * own gate checks every command Codex answers with, as for any other model.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { realSys, type Sys } from "../platform/run.ts";
import { ModelError, type ChatRequest, type Model } from "./types.ts";

/** Where a program installed for this person usually is. A Mac app opened from Finder has almost nothing on PATH. */
export const SEARCH_DIRS = ["/opt/homebrew/bin", "/usr/local/bin", join(homedir(), ".local", "bin"), join(homedir(), ".npm-global", "bin"), join(homedir(), ".bun", "bin"), "/usr/bin"];

export function findProgram(name: string, sys: Sys = realSys): string | null {
  for (const d of SEARCH_DIRS) if (sys.has(join(d, name))) return join(d, name);
  return sys.has(name) ? name : null;
}

/** The PATH a child program gets: its own folder and the usual places first, then Jarvis's own. */
export function childPath(program: string, sys: Sys = realSys): Record<string, string> {
  const dirs = [program.includes("/") ? dirname(program) : null, ...SEARCH_DIRS, sys.env.PATH ?? ""].filter(Boolean);
  return { PATH: [...new Set(dirs.join(":").split(":").filter(Boolean))].join(":") };
}

export const NO_CODEX = "The Codex CLI from OpenAI is not installed, so Jarvis cannot sign in with ChatGPT. Install Codex (see github.com/openai/codex), then choose Sign in with ChatGPT again.";
export const SIGNED_OUT = "Codex is not signed in. Choose Sign in with ChatGPT in Jarvis's setup, or run: codex login";

export type CodexStatus = { installed: boolean; signedIn: boolean; path: string | null; detail: string };

/** Whether Codex is installed and signed in, from `codex login status`. */
export async function codexStatus(sys: Sys = realSys): Promise<CodexStatus> {
  const path = findProgram("codex", sys);
  if (!path) return { installed: false, signedIn: false, path: null, detail: NO_CODEX };
  const r = await sys.run(path, ["login", "status"], { timeoutMs: 15000, env: childPath(path, sys) });
  const text = `${r.out}\n${r.err}`.trim();
  const signedIn = r.ok && /logged in/i.test(text) && !/not logged in/i.test(text);
  const how = /using\s+(.+)$/im.exec(text)?.[1]?.trim();
  return { installed: true, signedIn, path, detail: signedIn ? `Signed in to Codex${how ? ` using ${how}` : ""}.` : SIGNED_OUT };
}

/** Everything the model needs, as one text: Codex takes one prompt and the latest picture. */
export function codexPrompt(req: ChatRequest): string {
  const turns = req.messages.map((m) => {
    const text = m.parts.map((p) => (p.type === "text" ? p.text : "(the attached picture of the screen)")).join("\n");
    return `${m.role === "user" ? "JARVIS" : "YOU"}:\n${text}`;
  });
  return [
    req.system,
    "",
    "You are answering for Jarvis through Codex. Do not run any shell command, do not read or write files, do not use any tool. Reply only with Jarvis command lines, one per line, as described above.",
    "",
    ...turns,
    "",
    "YOU:",
  ].join("\n");
}

export class CodexError extends ModelError {}

export function readCodexError(out: string, err: string): string {
  const text = `${out}\n${err}`;
  if (/not logged in|log ?in required|please log ?in|unauthori[sz]ed|401|expired.*(token|session)|sign in/i.test(text)) return SIGNED_OUT;
  if (/usage limit|rate limit|quota/i.test(text)) return "Your ChatGPT plan's Codex limit is reached for now. Try again later, or choose another model in setup.";
  const last = text.trim().split("\n").filter((l) => l.trim()).slice(-2).join(" ").slice(0, 300);
  return `Codex did not answer${last ? `: ${last}` : "."}`;
}

export class Codex implements Model {
  readonly provider = "codex" as const;
  readonly model: string;
  readonly host = "OpenAI, through Codex";
  private readonly sys: Sys;
  private readonly path: string;
  constructor(o: { model: string; path: string; sys?: Sys }) {
    this.model = o.model; this.path = o.path; this.sys = o.sys ?? realSys;
  }

  args(work: string, image: string | null, out: string): string[] {
    return [
      "exec",
      ...(image ? ["--image", image] : []),
      "--ephemeral", "--skip-git-repo-check", "--sandbox", "read-only", "--color", "never",
      "--cd", work, "--output-last-message", out,
      ...(this.model ? ["--model", this.model] : []),
    ];
  }

  async complete(req: ChatRequest): Promise<string> {
    // A fresh folder only this user can open: the picture, Codex's answer, nothing else. Gone afterwards.
    const work = mkdtempSync(join(tmpdir(), "jarvis-codex-"));
    try {
      const lastImage = [...req.messages].reverse().flatMap((m) => m.parts).find((p) => p.type === "image");
      let image: string | null = null;
      if (lastImage && lastImage.type === "image") {
        image = join(work, lastImage.mime === "image/png" ? "screen.png" : "screen.jpg");
        writeFileSync(image, Buffer.from(lastImage.data, "base64"), { mode: 0o600 });
      }
      const out = join(work, "answer.txt");
      const r = await this.sys.run(this.path, this.args(work, image, out), { input: codexPrompt(req), timeoutMs: 240_000, env: childPath(this.path, this.sys), maxBytes: 16 * 1024 * 1024 });
      if (r.missing) throw new CodexError(NO_CODEX);
      let answer = "";
      try { answer = readFileSync(out, "utf8").trim(); } catch { answer = ""; }
      if (!r.ok || !answer) throw new CodexError(readCodexError(r.out, r.err));
      return answer;
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }
}
