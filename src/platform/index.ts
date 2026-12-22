/** The platform for this computer. Windows and Linux are preview: written against the same interface, untested. */
import type { Platform } from "./types.ts";
export * from "./types.ts";

export class UnsupportedPlatform extends Error {}

export async function pickPlatform(os: string = process.platform): Promise<Platform> {
  if (process.env.JARVIS_PLATFORM === "fake-background") return new (await import("./fake.ts")).BackgroundFakePlatform();
  if (process.env.JARVIS_PLATFORM === "fake") return new (await import("./fake.ts")).FakePlatform();
  if (os === "darwin") return new (await import("./macos.ts")).MacOS();
  if (os === "win32") return new (await import("./windows.ts")).Windows();
  if (os === "linux") return new (await import("./linux.ts")).Linux();
  throw new UnsupportedPlatform(`Jarvis runs on macOS, Windows and Linux. This computer reports "${os}".`);
}
