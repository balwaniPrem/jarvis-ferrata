#!/usr/bin/env node
/**
 * Build Jarvis for macOS: one program with Node inside (a Node single executable application), the menu bar app and
 * the helper, in Jarvis.app, then a .pkg and SHA256SUMS.txt.
 *
 *   npm run build                     this Mac's architecture
 *   npm run build -- --universal      Apple silicon and Intel
 *   npm run build -- --version 0.1.1
 *
 * Out, in dist/: Jarvis.app, Jarvis-<version>.pkg, install.sh, uninstall.sh, SHA256SUMS.txt.
 *
 * Steps: the TypeScript is bundled into one CommonJS file (esbuild); Node's single-executable blob is made from it;
 * the official Node program is downloaded from nodejs.org and checked against SHASUMS256.txt; the blob is put inside a
 * copy of it (postject); swiftc builds the menu bar app and the helper; the bundle is signed ad hoc and packaged with
 * pkgbuild.
 *
 * UNSIGNED: signing with a Developer ID and notarizing need an Apple Developer account (the owner's). Until then,
 * Gatekeeper asks the person to confirm the first time Jarvis opens on another Mac. Windows (MSI) and Linux
 * (AppImage) are built by the scripts in packaging/windows and packaging/linux, on those systems.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { localIdentity, sign, withSigningKeychain } from "./lib/signing.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BUILD = join(ROOT, ".build"), DIST = join(ROOT, "dist"), PKG = join(ROOT, "packaging", "macos");
const require = createRequire(import.meta.url);
const arg = (k, d) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : d; };
const VERSION = arg("--version", JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version);
const UNIVERSAL = process.argv.includes("--universal");
const NODE = process.version; // the blob must be made by the same Node version that runs it
const FUSE = "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2";
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: ["ignore", "pipe", "inherit"], ...opts });
const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const log = (s) => console.log(s);

if (process.platform !== "darwin") { console.error("This script builds the macOS app. See packaging/windows and packaging/linux for the others."); process.exit(2); }
if (!/^\d+\.\d+\.\d+$/.test(VERSION)) { console.error("--version must be x.y.z"); process.exit(2); }
mkdirSync(BUILD, { recursive: true });
rmSync(DIST, { recursive: true, force: true });
mkdirSync(DIST, { recursive: true });

/* 1. one JavaScript file, and the blob */
log(`Jarvis ${VERSION} on Node ${NODE}`);
const esbuild = await import("esbuild");
const bundle = join(BUILD, "jarvis.cjs");
await esbuild.build({
  entryPoints: [join(ROOT, "src", "main.ts")], outfile: bundle, bundle: true, platform: "node", format: "cjs", target: "node24",
  legalComments: "none", logLevel: "warning", logOverride: { "empty-import-meta": "silent" },
  define: { "process.env.JARVIS_BUILD_VERSION": JSON.stringify(VERSION) },
});
log("  bundled");

/* 2. the official Node program, checked; it also makes the blob (a packaged Node, like Homebrew's, may not have
   single executables built in) */
async function download(url, to) {
  const r = await fetch(url, { redirect: "follow" });
  if (!r.ok) throw new Error(`${url} answered ${r.status}`);
  writeFileSync(`${to}.part`, Buffer.from(await r.arrayBuffer()));
  renameSync(`${to}.part`, to);
}
async function officialNode(arch) {
  const dir = join(BUILD, "node", NODE, arch);
  const bin = join(dir, "node");
  if (existsSync(bin)) return bin;
  mkdirSync(dir, { recursive: true });
  const base = `https://nodejs.org/dist/${NODE}`;
  const name = `node-${NODE}-darwin-${arch}.tar.gz`;
  const sums = join(BUILD, "node", NODE, "SHASUMS256.txt");
  if (!existsSync(sums)) await download(`${base}/SHASUMS256.txt`, sums);
  const expected = readFileSync(sums, "utf8").split("\n").map((l) => l.trim().split(/\s+/)).find((p) => p[1] === name)?.[0];
  if (!expected) throw new Error(`${name} is not in SHASUMS256.txt`);
  const archive = join(dir, name);
  if (!existsSync(archive)) { log(`  downloading ${name}`); await download(`${base}/${name}`, archive); }
  const got = sha256(readFileSync(archive));
  if (got !== expected) throw new Error(`${name}: SHA-256 ${got} does not match SHASUMS256.txt. Not used.`);
  log(`  ${name}: SHA-256 matches SHASUMS256.txt`);
  const inner = `node-${NODE}-darwin-${arch}/bin/node`;
  run("/usr/bin/tar", ["-xf", archive, "-C", dir, inner]);
  renameSync(join(dir, inner), bin);
  chmodSync(bin, 0o755);
  return bin;
}
const blob = join(BUILD, "sea.blob");
writeFileSync(join(BUILD, "sea-config.json"), JSON.stringify({ main: bundle, output: blob, disableExperimentalSEAWarning: true, useSnapshot: false, useCodeCache: false }, null, 2));
run(await officialNode(process.arch === "arm64" ? "arm64" : "x64"), ["--experimental-sea-config", join(BUILD, "sea-config.json")]);
log("  made the single-executable blob");

async function seaProgram(arch, out) {
  copyFileSync(await officialNode(arch), out);
  chmodSync(out, 0o755);
  run("/usr/bin/codesign", ["--remove-signature", out]);
  const postject = join(dirname(require.resolve("postject/package.json")), "dist", "cli.js");
  run(process.execPath, [postject, out, "NODE_SEA_BLOB", blob, "--sentinel-fuse", FUSE, "--macho-segment-name", "NODE_SEA"]);
  return out;
}
const archs = UNIVERSAL ? ["arm64", "x64"] : [process.arch === "arm64" ? "arm64" : "x64"];
const work = join(BUILD, "macos");
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });
const programs = [];
for (const a of archs) programs.push(await seaProgram(a, join(work, `jarvis-${a}`)));
const cli = join(work, "jarvis-cli");
run("/usr/bin/lipo", ["-create", ...programs, "-output", cli]);
log("  jarvis: Node with Jarvis inside");

/* 3. the menu bar app and the helper */
run(process.execPath, [join(ROOT, "scripts", "build-helper.mjs"), ...(UNIVERSAL ? ["--universal"] : [])], { stdio: ["ignore", "inherit", "ignore"] });
const native = join(ROOT, "native", "macos", "build");

/* 4. Jarvis.app */
const app = join(DIST, "Jarvis.app");
mkdirSync(join(app, "Contents", "MacOS"), { recursive: true });
mkdirSync(join(app, "Contents", "Resources"), { recursive: true });
writeFileSync(join(app, "Contents", "Info.plist"), readFileSync(join(PKG, "Info.plist"), "utf8").replaceAll("@VERSION@", VERSION));
copyFileSync(join(native, "Jarvis"), join(app, "Contents", "MacOS", "Jarvis"));
copyFileSync(join(native, "jarvis-helper"), join(app, "Contents", "MacOS", "jarvis-helper"));
// "jarvis-cli", not "jarvis": macOS file names ignore case, and "Jarvis" is the menu bar app.
copyFileSync(cli, join(app, "Contents", "MacOS", "jarvis-cli"));
cpSync(join(ROOT, "assets", "fonts"), join(app, "Contents", "Resources", "fonts"), { recursive: true });
copyFileSync(join(ROOT, "LICENSE"), join(app, "Contents", "Resources", "LICENSE"));
// The app icon (the Ferrata mark with the viewfinder seal), drawn by the menu bar app itself at every size, then .icns.
const iconset = join(work, "Jarvis.iconset");
rmSync(iconset, { recursive: true, force: true });
run(join(native, "Jarvis"), ["--render-app-icon", iconset]);
run("/usr/bin/iconutil", ["-c", "icns", "-o", join(app, "Contents", "Resources", "Jarvis.icns"), iconset]);
copyFileSync(join(PKG, "uninstall.sh"), join(app, "Contents", "Resources", "uninstall.sh"));
writeFileSync(join(app, "Contents", "Resources", "VERSION"), `${VERSION}\n`);
for (const f of ["Jarvis", "jarvis-helper", "jarvis-cli"]) chmodSync(join(app, "Contents", "MacOS", f), 0o755);
// Signed inside out with this Mac's stable local identity (scripts/lib/signing.mjs), so macOS keeps Jarvis's
// permissions across builds; ad hoc when there is none. A release needs the Developer ID instead.
const { identity, reason } = localIdentity(log);
const signAll = () => {
  sign(join(app, "Contents", "MacOS", "jarvis-cli"), "ai.ferratalabs.jarvis.cli", identity);
  sign(join(app, "Contents", "MacOS", "jarvis-helper"), "ai.ferratalabs.jarvis.helper", identity);
  sign(app, "ai.ferratalabs.jarvis", identity);
};
if (identity) withSigningKeychain(signAll); else signAll();
log(`  ${app}: signed ${identity ? `with "${identity.name}" (${identity.hash.slice(0, 8)}), stable across builds` : `ad hoc (${reason}); macOS will treat each build as a new app`}`);

/* 5. the package, its checksum, and the install script */
const root = join(work, "root");
mkdirSync(join(root, "Applications"), { recursive: true });
cpSync(app, join(root, "Applications", "Jarvis.app"), { recursive: true });
const scripts = join(work, "scripts");
mkdirSync(scripts, { recursive: true });
copyFileSync(join(PKG, "postinstall"), join(scripts, "postinstall"));
chmodSync(join(scripts, "postinstall"), 0o755);
const comp = join(work, "component.plist");
run("/usr/bin/pkgbuild", ["--analyze", "--root", root, comp]);
run("/usr/bin/plutil", ["-replace", "0.BundleIsRelocatable", "-bool", "NO", comp]);
const pkgName = `Jarvis-${VERSION}.pkg`;
run("/usr/bin/pkgbuild", ["--root", root, "--component-plist", comp, "--scripts", scripts, "--identifier", "ai.ferratalabs.jarvis", "--version", VERSION, "--install-location", "/", join(DIST, pkgName)]);
copyFileSync(join(PKG, "install.sh"), join(DIST, "install.sh"));
copyFileSync(join(PKG, "uninstall.sh"), join(DIST, "uninstall.sh"));
chmodSync(join(DIST, "install.sh"), 0o755);
chmodSync(join(DIST, "uninstall.sh"), 0o755);
const sums = readdirSync(DIST).filter((f) => f.endsWith(".pkg")).map((f) => `${sha256(readFileSync(join(DIST, f)))}  ${f}`);
writeFileSync(join(DIST, "SHA256SUMS.txt"), sums.join("\n") + "\n");
log(`  ${pkgName}: UNSIGNED and not notarized (needs an Apple Developer ID). ${sums[0]}`);
