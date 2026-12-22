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
// The Jarvis panel: what it heard, its plan, a question, and the Dry run notice.
const base = emptyPanel("dry", "macos");
const panels: [string, object][] = [
  ["panel-heard.png", { ...base, seq: 1, status: "listening", partial: "open finder and show my downloads" }],
  ["panel-plan.png", { ...base, seq: 2, mode: "drive", status: "working", heard: "open Finder, then open the Downloads folder", task: "open Finder, then open the Downloads folder", steps: [{ text: "open Finder", state: "done" }, { text: "press cmd+alt+l", state: "done" }, { text: "click \"Send\"", state: "waiting", detail: "Waiting for your yes, in Jarvis's window." }] }],
  ["panel-question.png", { ...base, seq: 3, status: "question", heard: "let's go", task: "let's go", question: "What should I do? For example: open Finder" }],
  ["panel-dry-run.png", { ...base, seq: 4, status: "finished", heard: "open Finder", task: "open Finder", steps: [{ text: "open Finder", state: "planned" }], result: "Planned only. Switch to Drive to do it. Planned: open Finder", plannedOnly: true }],
];
for (const [name, state] of panels) {
  writeFileSync(join(dir, `${name}.html`), panelPage("preview", { inlineFonts: true, initial: state }));
  render(join(dir, `${name}.html`), name, 520, 560);
}
// Setup's error state: what a person sees after Save and start without ticking the box.
writeFileSync(join(dir, "setup-error.html"), onboardingPage({ ...config, provider: "codex" }, perms, "preview-token", { inlineFonts: true }).replace("</body>", "<script>show('neg','Read what Jarvis sends to this provider, in step 02, and tick the box first.')</script></body>"));
render(join(dir, "setup-error.html"), "setup-error.png", 960, 900);
if (dash) render(dash, "dashboard.png", 1240, 2300);
console.log(`Written to ${out}`);
