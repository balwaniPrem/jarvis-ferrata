/**
 * API keys, in the operating system's own store. Never in a file of Jarvis's, never printed, never logged.
 *
 *   macOS    the login keychain, through `security`. The key goes over standard input (`security -i`), so it is never
 *            in a process's arguments where another program could read it.
 *   Windows  (preview) a file encrypted with DPAPI for this Windows user, through PowerShell.
 *   Linux    (preview) the Secret Service, through `secret-tool`, the key on standard input.
 */
import { join } from "node:path";
import { dataDir } from "./paths.ts";
import { realSys, type Sys } from "./platform/run.ts";

export const SERVICE = "ai.ferratalabs.jarvis";

export interface Secrets {
  readonly where: string;
  get(account: string): Promise<string | null>;
  set(account: string, value: string): Promise<void>;
  delete(account: string): Promise<void>;
}

export class SecretError extends Error {}

const ACCOUNT = /^[a-z0-9-]{1,40}$/;
/** Keys are printable, with no spaces or quotes. Anything else is refused before it goes anywhere. */
export const KEY_SHAPE = /^[A-Za-z0-9._~+/=:-]{8,512}$/;

function check(account: string, value?: string) {
  if (!ACCOUNT.test(account)) throw new SecretError("That is not a provider name.");
  if (value !== undefined && !KEY_SHAPE.test(value)) throw new SecretError("That does not look like an API key: it should be letters, digits and . _ - + / = : ~ only, with no spaces.");
}

export class MacKeychain implements Secrets {
  readonly where = "the macOS keychain";
  private readonly sys: Sys;
  constructor(sys: Sys = realSys) { this.sys = sys; }
  async get(account: string) {
    check(account);
    const r = await this.sys.run("/usr/bin/security", ["find-generic-password", "-s", SERVICE, "-a", account, "-w"]);
    return r.ok ? r.out.replace(/\r?\n$/, "") || null : null;
  }
  async set(account: string, value: string) {
    check(account, value);
    const r = await this.sys.run("/usr/bin/security", ["-i"], { input: `add-generic-password -U -s ${SERVICE} -a ${account} -l "Jarvis ${account} key" -w "${value}"\n` });
    if (!r.ok || /error|could not/i.test(r.err)) throw new SecretError("The key could not be saved in the macOS keychain.");
  }
  async delete(account: string) {
    check(account);
    await this.sys.run("/usr/bin/security", ["delete-generic-password", "-s", SERVICE, "-a", account]);
  }
}

export class WindowsDpapi implements Secrets {
  readonly where = "a file encrypted for your Windows account (DPAPI)";
  private readonly sys: Sys;
  constructor(sys: Sys = realSys) { this.sys = sys; }
  private file(account: string) { return join(dataDir(), "keys", `${account}.dpapi`); }
  async get(account: string) {
    check(account);
    const script = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; $b=[IO.File]::ReadAllBytes($env:JARVIS_KEYFILE); [Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect($b,$null,'CurrentUser'))`;
    const r = await this.sys.run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `$env:JARVIS_KEYFILE='${this.file(account).replace(/'/g, "''")}'; ${script}`]);
    return r.ok ? r.out.trim() || null : null;
  }
  async set(account: string, value: string) {
    check(account, value);
    const f = this.file(account).replace(/'/g, "''");
    const script = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; $k=[Console]::In.ReadToEnd().Trim(); New-Item -ItemType Directory -Force -Path (Split-Path '${f}') | Out-Null; [IO.File]::WriteAllBytes('${f}', [Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($k),$null,'CurrentUser'))`;
    const r = await this.sys.run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { input: value });
    if (!r.ok) throw new SecretError("The key could not be saved.");
  }
  async delete(account: string) {
    check(account);
    await this.sys.run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `Remove-Item -Force -ErrorAction SilentlyContinue '${this.file(account).replace(/'/g, "''")}'`]);
  }
}

export class SecretTool implements Secrets {
  readonly where = "the Secret Service (secret-tool)";
  private readonly sys: Sys;
  constructor(sys: Sys = realSys) { this.sys = sys; }
  async get(account: string) {
    check(account);
    const r = await this.sys.run("secret-tool", ["lookup", "service", SERVICE, "account", account]);
    return r.ok ? r.out.replace(/\r?\n$/, "") || null : null;
  }
  async set(account: string, value: string) {
    check(account, value);
    const r = await this.sys.run("secret-tool", ["store", "--label", `Jarvis ${account} key`, "service", SERVICE, "account", account], { input: value });
    if (!r.ok) throw new SecretError(r.missing ? "secret-tool is not installed (libsecret-tools)." : "The key could not be saved.");
  }
  async delete(account: string) {
    check(account);
    await this.sys.run("secret-tool", ["clear", "service", SERVICE, "account", account]);
  }
}

/** For tests: keys held in memory only. */
export class MemorySecrets implements Secrets {
  readonly where = "memory (tests)";
  readonly map = new Map<string, string>();
  async get(a: string) { return this.map.get(a) ?? null; }
  async set(a: string, v: string) { check(a, v); this.map.set(a, v); }
  async delete(a: string) { this.map.delete(a); }
}

export function systemSecrets(platform: string = process.platform): Secrets {
  if (platform === "darwin") return new MacKeychain();
  if (platform === "win32") return new WindowsDpapi();
  return new SecretTool();
}
