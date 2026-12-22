/**
 * Where Jarvis keeps things on this computer. Everything is under one folder only this user can open:
 *
 *   macOS    ~/Library/Application Support/Jarvis
 *   Windows  %APPDATA%\Jarvis
 *   Linux    $XDG_DATA_HOME/jarvis (or ~/.local/share/jarvis)
 *
 * JARVIS_HOME overrides it (tests use a fresh folder). The policy an IT team pushes lives in a system folder that
 * only an administrator can write (policy.ts).
 */
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export function dataDir(env: Record<string, string | undefined> = process.env, platform: string = process.platform): string {
  if (env.JARVIS_HOME) return env.JARVIS_HOME;
  if (platform === "darwin") return join(homedir(), "Library", "Application Support", "Jarvis");
  if (platform === "win32") return join(env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "Jarvis");
  return join(env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), "jarvis");
}

export function ensureDir(dir: string): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export function managedPolicyPath(env: Record<string, string | undefined> = process.env, platform: string = process.platform): string {
  if (env.JARVIS_MANAGED_POLICY) return env.JARVIS_MANAGED_POLICY;
  if (platform === "darwin") return "/Library/Application Support/Jarvis/policy.json";
  if (platform === "win32") return join(env.ProgramData ?? "C:\\ProgramData", "Jarvis", "policy.json");
  return "/etc/jarvis/policy.json";
}

/** The folder this program runs from: the source tree in development, the app bundle's Contents/MacOS when installed. */
function programDir(): string {
  // In the single executable, there is no source tree: the program is Node itself.
  return dirname(process.execPath);
}

/** The repository root, when running from source. */
function sourceRoot(): string | null {
  // __dirname exists in the bundled (CommonJS) program; import.meta in the source (ES module).
  let here: string | undefined;
  try { here = typeof __dirname === "string" ? __dirname : undefined; } catch { here = undefined; }
  if (!here) { try { here = import.meta.dirname; } catch { here = undefined; } }
  if (!here) return null;
  let d = here;
  for (let i = 0; i < 4; i++) { if (existsSync(join(d, "package.json")) && existsSync(join(d, "assets"))) return d; d = dirname(d); }
  return null;
}

/** Where fonts and other assets are: JARVIS_RESOURCES, the app bundle's Resources, or the source tree's assets. */
export function resourcesDir(env: Record<string, string | undefined> = process.env): string | null {
  const candidates = [env.JARVIS_RESOURCES, join(programDir(), "..", "Resources"), join(programDir(), "resources")];
  const src = sourceRoot();
  if (src) candidates.push(join(src, "assets"));
  for (const c of candidates) if (c && existsSync(join(c, "fonts"))) return c;
  return null;
}

/** The macOS helper: beside the program when installed, or native/macos/build in the source tree. */
export function helperPath(env: Record<string, string | undefined> = process.env): string | null {
  const candidates = [env.JARVIS_HELPER, join(programDir(), "jarvis-helper")];
  const src = sourceRoot();
  if (src) candidates.push(join(src, "native", "macos", "build", "jarvis-helper"));
  for (const c of candidates) if (c && existsSync(c)) return c;
  return null;
}
