/**
 * A local code-signing identity for this Mac that stays the same from build to build, so macOS keeps Jarvis's
 * Screen Recording and Accessibility switches across updates. (Ad hoc signatures change with every build, so each
 * update looked like a new app and the old switches stopped applying.)
 *
 * What it creates, once, in ~/.jarvis-signing (a folder only this user can open, outside every repository):
 *   jarvis-signing.keychain-db  a keychain of its own holding one self-signed certificate and its private key,
 *                               "Jarvis Local Signing (this Mac)", usable for code signing only, valid 10 years
 *   keychain-password           that keychain's random password (mode 600), so builds unlock it without a prompt
 *   certificate.pem             the public certificate, for reference
 *
 * It does not touch the login keychain and needs no password or prompt. It is for builds on this Mac only: a release
 * needs Ferrata Labs' Developer ID (and notarization), which this does not replace.
 *
 * JARVIS_SIGNING=adhoc skips it.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";

export const DIR = join(homedir(), ".jarvis-signing");
export const KEYCHAIN = join(DIR, "jarvis-signing.keychain-db");
export const NAME = "Jarvis Local Signing (this Mac)";
const run = (cmd, args, input) => execFileSync(cmd, args, { stdio: ["pipe", "pipe", "pipe"], input }).toString();

function identityHash() {
  // Untrusted self-signed identities are listed without -v; codesign can still use them.
  const out = run("/usr/bin/security", ["find-identity", "-p", "codesigning", KEYCHAIN]);
  const m = new RegExp(`([0-9A-F]{40})\\s+"${NAME.replace(/[()]/g, "\\$&")}"`).exec(out);
  return m ? m[1] : null;
}

function create(log) {
  mkdirSync(DIR, { recursive: true, mode: 0o700 });
  chmodSync(DIR, 0o700);
  const password = randomBytes(24).toString("hex");
  writeFileSync(join(DIR, "keychain-password"), password, { mode: 0o600 });
  const tmp = join(DIR, "work");
  mkdirSync(tmp, { recursive: true, mode: 0o700 });
  try {
    writeFileSync(join(tmp, "req.cnf"), [
      "[req]", "distinguished_name=dn", "x509_extensions=ext", "prompt=no",
      "[dn]", `CN=${NAME}`, "O=Ferrata Labs (local build)",
      "[ext]", "basicConstraints=critical,CA:false", "keyUsage=critical,digitalSignature", "extendedKeyUsage=critical,codeSigning", "subjectKeyIdentifier=hash",
    ].join("\n") + "\n");
    run("/usr/bin/openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "3650", "-config", join(tmp, "req.cnf"), "-keyout", join(tmp, "key.pem"), "-out", join(DIR, "certificate.pem")]);
    const p12pass = randomBytes(12).toString("hex");
    run("/usr/bin/openssl", ["pkcs12", "-export", "-inkey", join(tmp, "key.pem"), "-in", join(DIR, "certificate.pem"), "-name", NAME, "-out", join(tmp, "id.p12"), "-passout", `pass:${p12pass}`]);
    run("/usr/bin/security", ["create-keychain", "-p", password, KEYCHAIN]);
    run("/usr/bin/security", ["set-keychain-settings", KEYCHAIN]); // no automatic lock
    run("/usr/bin/security", ["unlock-keychain", "-p", password, KEYCHAIN]);
    run("/usr/bin/security", ["import", join(tmp, "id.p12"), "-k", KEYCHAIN, "-P", p12pass, "-T", "/usr/bin/codesign"]);
    // Lets codesign use the key without a prompt.
    run("/usr/bin/security", ["set-key-partition-list", "-S", "apple-tool:,apple:,codesign:", "-s", "-k", password, KEYCHAIN]);
    log(`  created the local signing identity "${NAME}" in ${KEYCHAIN}`);
  } finally {
    // The private key now lives only in that keychain.
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** The identity to sign with, or null for ad hoc, with the reason. */
export function localIdentity(log = console.log) {
  if (process.env.JARVIS_SIGNING === "adhoc") return { identity: null, reason: "JARVIS_SIGNING=adhoc" };
  try {
    if (!existsSync(KEYCHAIN)) create(log);
    const password = readFileSync(join(DIR, "keychain-password"), "utf8").trim();
    run("/usr/bin/security", ["unlock-keychain", "-p", password, KEYCHAIN]);
    const hash = identityHash();
    if (!hash) return { identity: null, reason: `no "${NAME}" identity in ${KEYCHAIN}` };
    return { identity: { hash, keychain: KEYCHAIN, name: NAME } };
  } catch (e) {
    return { identity: null, reason: String(e?.stderr ?? e?.message ?? e).trim().split("\n").pop() };
  }
}

/**
 * Run `fn` with the signing keychain on the user's keychain search list (codesign looks only there), then put the list
 * back exactly as it was.
 */
export function withSigningKeychain(fn) {
  const before = run("/usr/bin/security", ["list-keychains", "-d", "user"]).split("\n").map((l) => l.trim().replace(/^"|"$/g, "")).filter(Boolean);
  if (!before.includes(KEYCHAIN)) run("/usr/bin/security", ["list-keychains", "-d", "user", "-s", ...before, KEYCHAIN]);
  try { return fn(); } finally {
    if (!before.includes(KEYCHAIN)) run("/usr/bin/security", ["list-keychains", "-d", "user", "-s", ...before]);
  }
}

/** Sign one file or bundle: with the local identity and a fixed designated requirement, or ad hoc. */
export function sign(path, identifier, identity) {
  if (!identity) {
    execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", "--identifier", identifier, path], { stdio: ["ignore", "ignore", "pipe"] });
    return;
  }
  const requirement = `designated => identifier "${identifier}" and certificate leaf = H"${identity.hash}"`;
  execFileSync("/usr/bin/codesign", ["--force", "--keychain", identity.keychain, "--sign", identity.hash, "--identifier", identifier, `-r=${requirement}`, path], { stdio: ["ignore", "ignore", "pipe"] });
}
