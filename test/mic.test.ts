/**
 * The microphone (0.2.4): with voice processing on, a MacBook Pro's input arrives as nine channels and only the first
 * carries the voice. 0.2.3 handed all nine to the recognizer, which heard nothing and said nothing. These check, in the
 * source, that both listening paths go through one converter to mono, take the first channel, check the Microphone
 * permission, log the level every second, and tell the person when there is no sound or no words.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const voice = readFileSync(join(ROOT, "tray/macos/Voice.swift"), "utf8");
const tray = readFileSync(join(ROOT, "tray/macos/JarvisTray.swift"), "utf8");
const agent = readFileSync(join(ROOT, "src/tray-agent.ts"), "utf8");

test("both listening paths use the one microphone component, never a raw tap into the recognizer", () => {
  assert.match(voice, /final class MicInput/);
  assert.match(voice, /let mic = MicInput\(\)/, "the session");
  assert.match(tray, /let mic = MicInput\(\)/, "hold to talk");
  assert.ok(!/installTap\([^)]*\)\s*\{[^}]*request\?\.append\(buf\)/.test(voice + tray), "no tap appends raw buffers");
  assert.ok(!/req\.append\(buf\)/.test(tray), "hold to talk does not append raw buffers");
});

test("several channels become mono by taking the first channel, not by averaging", () => {
  assert.match(voice, /commonFormat: \.pcmFormatFloat32, sampleRate: f\.sampleRate, channels: 1/);
  assert.match(voice, /if f\.channelCount > 1 \{ c\.channelMap = \[0\] \}/);
  assert.ok(!/downmix = true/.test(voice));
});

test("the Microphone permission is checked and asked for before listening", () => {
  assert.match(voice, /AVCaptureDevice\.authorizationStatus\(for: \.audio\)/);
  assert.match(voice, /AVCaptureDevice\.requestAccess\(for: \.audio\)/);
  assert.match(voice, /MicInput\.permission \{/);
  assert.match(tray, /MicInput\.permission \{/);
});

test("the level is logged every second while listening, in every build, as a number only", () => {
  const tick = voice.slice(voice.indexOf("private func tick()"), voice.indexOf("func inject("));
  assert.match(tick, /appLog\(String\(format: "mic level %@ peak=%\.4f"/);
  assert.ok(!/JARVIS_EVIDENCE/.test(tick), "not only in checks");
});

test("no sound in 3 s and sound without words in 5 s are said in the panel; silent voice processing falls back", () => {
  assert.match(voice, /I can't hear the microphone: check that Jarvis is allowed in Microphone settings and the right input is chosen/);
  assert.match(voice, /I hear sound but no words yet\./);
  assert.match(voice, /quiet >= 2[\s\S]*open\(echoCancel: false\)/);
  assert.match(tray, /"c": "voice-hint"/);
  assert.match(agent, /case "voice-hint": if \(typeof m\.text === "string"\) showPanel\(\{ error: m\.text \}\)/);
});

test("a recording can go through the same converter into live recognition, in checks only", () => {
  assert.match(voice, /func inject\(_ path: String, done/);
  assert.match(tray, /case "voice-inject": if let p = m\["path"\] as\? String, checksMode/);
});
