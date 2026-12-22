#!/usr/bin/env node
/** Build and run the native checks (native/macos/Tests): the listening decisions, with no microphone. macOS only. */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
if (process.platform !== "darwin") { console.log("Native checks run on macOS only."); process.exit(0); }
const dir = join(ROOT, "native", "macos", "build");
mkdirSync(dir, { recursive: true });
const out = join(dir, "listening-tests");
const sources = [join(ROOT, "tray", "macos", "Listening.swift"), join(ROOT, "native", "macos", "Tests", "main.swift")];
const sdkDir = "/Library/Developer/CommandLineTools/SDKs";
const sdks = ["", ...(existsSync(sdkDir) ? readdirSync(sdkDir).filter((s) => /^MacOSX\d+(\.\d+)*\.sdk$/.test(s)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true })) : [])];
let problem = null;
for (const sdk of sdks) {
  try { execFileSync("/usr/bin/xcrun", ["swiftc", ...(sdk ? ["-sdk", join(sdkDir, sdk)] : []), ...sources, "-o", out], { stdio: ["ignore", "pipe", "pipe"] }); problem = null; break; } catch (e) { problem = e; }
}
if (problem) { process.stderr.write(String(problem.stderr ?? problem)); process.exit(1); }
execFileSync(out, { stdio: "inherit" });
