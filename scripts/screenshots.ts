/**
 * Render the screens Jarvis draws to PNG files, for documentation (macOS, with the helper's `render`):
 *
 *   node scripts/screenshots.ts <folder> [--dashboard http://127.0.0.1:4747/]
 *
 * Onboarding and the confirm prompt are drawn from the same code the app uses, with the fonts embedded. The dashboard
 * is drawn from a running Jarvis, so it shows that computer's own record.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadConfig } from "../src/config.ts";
import { helperPath } from "../src/paths.ts";
import { pickPlatform } from "../src/platform/index.ts";
import { confirmPage } from "../src/ui/confirm.ts";
import { onboardingPage } from "../src/ui/onboarding.ts";
import { panelPage } from "../src/ui/panel.ts";
import { emptyPanel } from "../src/panel.ts";

const out = resolve(process.argv[2] ?? "screenshots");
const dash = process.argv.includes("--dashboard") ? process.argv[process.argv.indexOf("--dashboard") + 1] : null;
const helper = helperPath();
if (!helper) throw new Error("Build the helper first: npm run build:helper");
const dir = mkdtempSync(join(tmpdir(), "jarvis-shots-"));
const render = (src: string, name: string, w: number, h: number) => {
  execFileSync(helper, ["render", "--html", src, "--out", join(out, name), "--width", String(w), "--height", String(h)], { stdio: "inherit", timeout: 30000 });
};

const config = loadConfig();
const perms = await (await pickPlatform()).permissions();
writeFileSync(join(dir, "onboarding.html"), onboardingPage({ ...config, provider: "anthropic" }, perms, "preview-token", { inlineFonts: true }));
render(join(dir, "onboarding.html"), "onboarding.png", 960, 2300);
writeFileSync(join(dir, "confirm.html"), confirmPage({ title: "Send this?", action: 'Click "Send" in Mail', body: "Jarvis wants to do this for you.", reason: 'The button says "Send". Jarvis asks before it may send.' }));
render(join(dir, "confirm.html"), "confirm-prompt.png", 480, 360);
writeFileSync(join(dir, "confirm-password.html"), confirmPage({ title: "Type into a password field?", action: "Type 12 characters in Safari", body: "Jarvis wants to do this for you.", reason: "The field in focus is a password field. Jarvis asks before it may type into a password field." }));
render(join(dir, "confirm-password.html"), "confirm-prompt-password.png", 480, 360);
// The activity panel, in the states a task goes through, and the island in every state.
const base = emptyPanel("drive", "macos");
const mail = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="#fff"/><rect width="90" height="200" fill="#eceae5"/><rect x="104" y="14" width="190" height="9" fill="#37352f"/><rect x="104" y="34" width="140" height="6" fill="#b9b5ac"/><rect x="104" y="60" width="200" height="6" fill="#d8d5cf"/><rect x="104" y="74" width="186" height="6" fill="#d8d5cf"/><rect x="104" y="88" width="120" height="6" fill="#d8d5cf"/></svg>')}`;
const feed = [
  { id: 1, kind: "look", text: "Looked at Mail", detail: "46 controls", thumb: true },
  { id: 2, kind: "model", text: "Mail is open behind your work. I will read the newest messages to find Ana's." },
  { id: 3, kind: "step", text: "Read the newest messages in Mail's inbox", state: "done" },
];
const panels: [string, object, number][] = [
  ["panel-listening.png", { ...base, seq: 1, status: "listening", wake: true, partial: "draft a reply to Ana saying Friday works" }, 230],
  ["panel-working.png", { ...base, seq: 2, status: "working", model: "claude-opus-5-5", wake: true, task: "Draft a reply to Ana saying Friday works", feed: [...feed, { id: 4, kind: "model", text: "Ana asked about Friday at 3. I am writing", live: true }] }, 470],
  ["panel-send.png", { ...base, seq: 3, status: "waiting", model: "claude-opus-5-5", wake: true, task: "Send Ana a note that Friday works", feed, confirm: { id: "1", kind: "confirm", title: "Send this?", action: 'Send an email to ana@example.com: "Friday"', details: "To: ana@example.com\nSubject: Friday\n\nHi Ana,\n\nFriday at 3 works. See you then.", reason: "This goes out to someone else. Jarvis asks before it may send.", allow: "Allow once", deny: "Not now" } }, 640],
  ["panel-screen.png", { ...base, seq: 4, status: "waiting", model: "claude-opus-5-5", wake: true, task: "Move the red square to the left", feed: [{ id: 1, kind: "look", text: "Looked at Figma", detail: "12 controls", thumb: true }], confirm: { id: "2", kind: "confirm", voiceEligible: true, idle: true, title: "I need your screen for a few seconds", action: "Click a spot in Figma", reason: "This step cannot be done in the background. Jarvis asks before it may use your mouse and keyboard.", allow: "Use it now", deny: "Not now" } }, 520],
  ["panel-question.png", { ...base, seq: 5, status: "question", task: "Add lunch with Sam on Thursday", feed: [], question: "What time on Thursday?" }, 260],
  ["panel-done.png", { ...base, seq: 6, status: "finished", task: "Draft a reply to Ana saying Friday works", wake: true, pinned: true, feed: [...feed, { id: 5, kind: "step", text: 'Save a draft in Mail to ana@example.com: "Friday"', state: "done" }], result: "The reply to Ana is in Drafts. It is not sent." }, 540],
  ["panel-error.png", { ...base, seq: 7, status: "error", task: "What is on my calendar today?", feed: [{ id: 1, kind: "step", text: "Read your calendar", state: "failed", detail: "macOS has not allowed Jarvis to control that application." }], error: "To allow it: System Settings, Privacy & Security, Automation, Jarvis, then turn on Calendar." }, 330],
  ["panel-dry-run.png", { ...base, mode: "dry", seq: 8, status: "finished", task: "Make a note called Groceries", feed: [{ id: 1, kind: "step", text: 'Make the note "Groceries"', state: "planned" }], result: "Planned only", plannedOnly: true }, 330],
];
for (const [name, state, h] of panels) {
  writeFileSync(join(dir, `${name}.html`), panelPage("preview", { inlineFonts: true, initial: state, thumbs: { 1: mail } }));
  render(join(dir, `${name}.html`), name, 460, h);
}
const app = join(import.meta.dirname, "..", "native", "macos", "build", "Jarvis");
execFileSync(app, ["--render-island", out], { stdio: "inherit", timeout: 60000 });
// Setup's error state: what a person sees after Save and start without ticking the box.
writeFileSync(join(dir, "setup-error.html"), onboardingPage({ ...config, provider: "codex" }, perms, "preview-token", { inlineFonts: true }).replace("</body>", "<script>show('neg','Read what Jarvis sends to this provider, in step 02, and tick the box first.')</script></body>"));
render(join(dir, "setup-error.html"), "setup-error.png", 960, 900);
if (dash) render(dash, "dashboard.png", 1240, 2300);
console.log(`Written to ${out}`);
