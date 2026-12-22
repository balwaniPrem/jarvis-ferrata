#!/usr/bin/env node
/**
 * Build the macOS native pieces with swiftc from the Command Line Tools: the helper (jarvis-helper) and the menu bar
 * app (Jarvis). Out: native/macos/build/. Run on macOS only. `--universal` builds Apple silicon and Intel together.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "native", "macos", "build");
const universal = process.argv.includes("--universal");
if (process.platform !== "darwin") { console.error("The native pieces build on macOS only."); process.exit(2); }
mkdirSync(OUT, { recursive: true });

const shared = join(ROOT, "native", "macos", "Shared", "Shared.swift");
const targets = universal ? [["arm64", "arm64-apple-macos14"], ["x64", "x86_64-apple-macos14"]] : [[process.arch === "arm64" ? "arm64" : "x64", process.arch === "arm64" ? "arm64-apple-macos14" : "x86_64-apple-macos14"]];
const sdkDir = "/Library/Developer/CommandLineTools/SDKs";
const sdks = ["", ...(existsSync(sdkDir) ? readdirSync(sdkDir).filter((s) => /^MacOSX\d+(\.\d+)*\.sdk$/.test(s)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true })) : [])];

function swiftc(name, sources, extra = []) {
  const outs = [];
  for (const [arch, triple] of targets) {
    const out = join(OUT, `${name}-${arch}`);
    let lastError = null;
    for (const sdk of sdks) {
      try {
        execFileSync("/usr/bin/xcrun", ["swiftc", "-O", ...(sdk ? ["-sdk", join(sdkDir, sdk)] : []), "-target", triple, ...extra, ...sources, "-o", out], { stdio: ["ignore", "pipe", "pipe"] });
        lastError = null;
        break;
      } catch (e) { lastError = e; }
    }
    if (lastError) { process.stderr.write(String(lastError.stderr ?? lastError)); throw new Error(`swiftc could not build ${name}`); }
    outs.push(out);
  }
  const final = join(OUT, name);
  execFileSync("/usr/bin/lipo", ["-create", ...outs, "-output", final]);
  execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", final]);
  console.log(`  ${name}: ${final}`);
  return final;
}

const helperDir = join(ROOT, "native", "macos", "Helper");
swiftc("jarvis-helper", [shared, ...readdirSync(helperDir).filter((f) => f.endsWith(".swift")).map((f) => join(helperDir, f))]);
const trayDir = join(ROOT, "tray", "macos");
swiftc("Jarvis", [shared, ...readdirSync(trayDir).filter((f) => f.endsWith(".swift")).map((f) => join(trayDir, f))], ["-parse-as-library"]);
