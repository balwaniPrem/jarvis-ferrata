// jarvis-helper: the small native program Jarvis uses on macOS. One subcommand per call, JSON out.
//
//   check                          permissions: accessibility, screen recording, secure text entry
//   front                          the application in front (name, bundle id, pid). Never a window title.
//   running                        the names of the applications running with a window (for private-window checks)
//   transcribe FILE                (checks) a recording through the same on-device speech recognition
//   simulate-person esc2|mouse|hotkey-tap|hotkey-hold|click X Y|type TEXT|enter   (unmarked: as the person)
//                                  (checks) events WITHOUT Jarvis's marker, as if from the person
//   request-screen                 asks macOS for Screen Recording (its own prompt)
//   request-accessibility          asks macOS for Accessibility (its own prompt)
//   windows-of PID                 a process's on-screen windows: layer and frame only, never titles
//   release-all [REASON]           let go of every modifier, key and mouse button (key-ups and button-ups only)
//   front-edited                   whether the front window has unsaved changes (true, false or null), never its title
//   screen                         the main screen's size in points
//   capture --out F [--max-width N] [--format jpeg|png] [--hide APP]...
//                                  a picture of the main screen with every window of the hidden apps left out
//   elements [--max N]             elements of the window in front (accessibility)
//   element-at X Y                 the element under a point
//   focused                        the focused element: role, label, whether it is a password field
//   click X Y [--button right] [--count N]
//   type                           types the text read from standard input (never from the arguments)
//   key COMBO                      e.g. cmd+shift+t, enter, esc
//   scroll DX DY                   in lines; negative DY scrolls up
//   point X Y TEXT                 shows where something is for a few seconds, without acting
//   watch [--record] [--capture-text]
//                                  one JSON line per event: the person's input (never which key), Esc twice,
//                                  and, while recording a task, clicks, shortcuts and typed-character counts
//   target, window-capture, window-elements, ax-press, ax-set, ax-menu, raise
//                                  working in the background: see Background.swift
//   confirm                        reads {html,width,height,title} from standard input, shows it, prints {"ok":bool}
//   render --html F|URL --out F [--width W] [--height H] [--wait SECONDS]
//                                  draws an HTML file, or a page on 127.0.0.1, to a PNG, for documentation
//   listen --out F [--max-seconds N]
//                                  records the microphone until standard input closes or the time is up
//
// Every event it posts carries Jarvis's marker, so the watcher never mistakes Jarvis for the person.
import AppKit
import ApplicationServices
import Carbon.HIToolbox
import Foundation
import ScreenCaptureKit
import Speech
import WebKit

let args = Array(CommandLine.arguments.dropFirst())
func out(_ obj: Any) { print(jsonLine(obj)); fflush(stdout) }
func fail(_ message: String, code: Int32 = 1) -> Never {
    out(["error": message]); exit(code)
}
func opt(_ name: String) -> String? {
    guard let i = args.firstIndex(of: name), i + 1 < args.count else { return nil }
    return args[i + 1]
}
func opts(_ name: String) -> [String] {
    var r: [String] = []
    var i = 0
    while i < args.count { if args[i] == name, i + 1 < args.count { r.append(args[i + 1]); i += 2 } else { i += 1 } }
    return r
}
func num(_ s: String?) -> Double? { s.flatMap(Double.init) }

// ------------------------------------------------------------------ accessibility

func attr(_ el: AXUIElement, _ name: String) -> AnyObject? {
    var v: AnyObject?
    return AXUIElementCopyAttributeValue(el, name as CFString, &v) == .success ? v : nil
}
func str(_ el: AXUIElement, _ name: String) -> String {
    if let s = attr(el, name) as? String { return s.trimmingCharacters(in: .whitespacesAndNewlines) }
    return ""
}
func frame(_ el: AXUIElement) -> CGRect? {
    guard let p = attr(el, kAXPositionAttribute), let s = attr(el, kAXSizeAttribute) else { return nil }
    var pt = CGPoint.zero, sz = CGSize.zero
    AXValueGetValue(p as! AXValue, .cgPoint, &pt)
    AXValueGetValue(s as! AXValue, .cgSize, &sz)
    return CGRect(origin: pt, size: sz)
}
func clip(_ s: String, _ n: Int) -> String { s.count > n ? String(s.prefix(n)) + "…" : s }

let interesting: Set<String> = [
    "AXButton", "AXTextField", "AXTextArea", "AXCheckBox", "AXRadioButton", "AXPopUpButton", "AXMenuButton",
    "AXLink", "AXComboBox", "AXSlider", "AXMenuItem", "AXStaticText", "AXImage", "AXTab", "AXCell", "AXSearchField",
    "AXDisclosureTriangle", "AXIncrementor", "AXColorWell", "AXSegmentedControl",
]

/// One element, as Jarvis describes it. A window's title is never read; a password field's value is never read.
func describe(_ el: AXUIElement, app: String) -> [String: Any]? {
    let role = str(el, kAXRoleAttribute)
    guard !role.isEmpty, role != "AXWindow" else { return nil }
    let subrole = str(el, kAXSubroleAttribute)
    let secure = subrole == "AXSecureTextField"
    var label = str(el, kAXTitleAttribute)
    if label.isEmpty { label = str(el, kAXDescriptionAttribute) }
    if label.isEmpty { label = str(el, kAXPlaceholderValueAttribute) }
    if label.isEmpty { label = str(el, kAXHelpAttribute) }
    var value = ""
    if !secure, role == "AXStaticText" { if label.isEmpty { label = str(el, kAXValueAttribute) } }
    else if !secure, ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"].contains(role) { value = str(el, kAXValueAttribute) }
    guard let f = frame(el), f.width > 1, f.height > 1 else { return nil }
    var d: [String: Any] = [
        "role": subrole.isEmpty ? role : "\(role)/\(subrole)", "label": clip(label, 80),
        "x": Int(f.origin.x), "y": Int(f.origin.y), "w": Int(f.width), "h": Int(f.height), "app": app,
    ]
    if !value.isEmpty { d["value"] = clip(value, 200) }
    if secure { d["secure"] = true }
    if let e = attr(el, kAXEnabledAttribute) as? Bool, !e { d["enabled"] = false }
    if let fo = attr(el, kAXFocusedAttribute) as? Bool, fo { d["focused"] = true }
    return d
}

func frontApp() -> NSRunningApplication? { NSWorkspace.shared.frontmostApplication }

func elements(max: Int) -> [[String: Any]] {
    guard let app = frontApp() else { return [] }
    let root = AXUIElementCreateApplication(app.processIdentifier)
    AXUIElementSetMessagingTimeout(root, 0.5)
    let name = app.localizedName ?? ""
    var list: [[String: Any]] = []
    let deadline = Date().addingTimeInterval(2.0)
    var starts: [AXUIElement] = []
    if let w = attr(root, kAXFocusedWindowAttribute) { starts.append(w as! AXUIElement) }
    else if let w = attr(root, kAXMainWindowAttribute) { starts.append(w as! AXUIElement) }
    var queue: [(AXUIElement, Int)] = starts.map { ($0, 0) }
    while !queue.isEmpty, list.count < max, Date() < deadline {
        let (el, depth) = queue.removeFirst()
        let role = str(el, kAXRoleAttribute)
        if interesting.contains(role), let d = describe(el, app: name) {
            // Static text with nothing in it says nothing.
            if !(role == "AXStaticText" && (d["label"] as? String ?? "").isEmpty) { list.append(d) }
        }
        if depth < 30, let kids = attr(el, kAXChildrenAttribute) as? [AXUIElement] {
            for k in kids { queue.append((k, depth + 1)) }
        }
    }
    return list
}

func elementAt(_ x: Double, _ y: Double) -> [String: Any]? {
    let sys = AXUIElementCreateSystemWide()
    var el: AXUIElement?
    guard AXUIElementCopyElementAtPosition(sys, Float(x), Float(y), &el) == .success, let e = el else { return nil }
    var pid: pid_t = 0
    AXUIElementGetPid(e, &pid)
    let app = NSRunningApplication(processIdentifier: pid)?.localizedName ?? ""
    return describe(e, app: app)
}

func focused() -> [String: Any] {
    let sys = AXUIElementCreateSystemWide()
    let app = frontApp()?.localizedName
    guard let f = attr(sys, kAXFocusedUIElementAttribute) else {
        return ["role": "", "label": "", "secure": IsSecureEventInputEnabled(), "app": app as Any]
    }
    let el = f as! AXUIElement
    let role = str(el, kAXRoleAttribute), subrole = str(el, kAXSubroleAttribute)
    var label = str(el, kAXTitleAttribute)
    if label.isEmpty { label = str(el, kAXDescriptionAttribute) }
    if label.isEmpty { label = str(el, kAXPlaceholderValueAttribute) }
    return ["role": subrole.isEmpty ? role : "\(role)/\(subrole)", "label": clip(label, 80),
            "secure": subrole == "AXSecureTextField" || IsSecureEventInputEnabled(), "app": app as Any]
}

// ------------------------------------------------------------------ input

/// Events come from Jarvis's own private keyboard state. Never the shared HID state: modifiers on Jarvis's shortcuts
/// (Command, Shift, Fn) would then stay held for the whole Mac, and every key the person typed after would be a shortcut.
/// Each event carries exactly the modifiers it names and its own characters, so apps still read plain keys.
let eventSource: CGEventSource? = {
    let s = CGEventSource(stateID: .privateState)
    s?.localEventsSuppressionInterval = 0
    return s
}()

func post(_ e: CGEvent?) {
    guard let e = e else { return }
    e.setIntegerValueField(.eventSourceUserData, value: jarvisEventMarker)
    track(e)
    e.post(tap: .cghidEventTap)
}

// ------------------------------------------------------------------ nothing stays held
//
// Every key and mouse button Jarvis presses is released in the same call (down and up are paired), and these make sure
// of it when something goes wrong:
//   - `held` tracks what this process has pressed and not yet released;
//   - releaseAll() lets go of every modifier, every key still held and any mouse button down, from the private state;
//   - each input command ends with a finally-path release, and SIGTERM, SIGINT and SIGHUP release before exiting;
//   - a watchdog releases everything and exits if the agent that called this process is gone, or if anything has been
//     held for two seconds (no step holds a key that long).
// Release only ever sends key-ups and button-ups: it never presses anything.

let heldLock = NSLock()
var held: [String: Date] = [:]

func track(_ e: CGEvent) {
    heldLock.lock(); defer { heldLock.unlock() }
    switch e.type {
    case .keyDown: held["k\(e.getIntegerValueField(.keyboardEventKeycode))"] = Date()
    case .keyUp: held.removeValue(forKey: "k\(e.getIntegerValueField(.keyboardEventKeycode))")
    case .leftMouseDown: held["mL"] = Date()
    case .leftMouseUp: held.removeValue(forKey: "mL")
    case .rightMouseDown: held["mR"] = Date()
    case .rightMouseUp: held.removeValue(forKey: "mR")
    default: break
    }
}

/// Modifier keys: Command, Shift, Option, Control (left and right), Caps Lock is never touched, Fn.
let modifierKeyCodes: [CGKeyCode] = [55, 54, 56, 60, 58, 61, 59, 62, 63]

func releaseAll(_ reason: String) {
    heldLock.lock(); let keys = held.keys.filter { $0.hasPrefix("k") }.compactMap { CGKeyCode($0.dropFirst()) }; let mice = held.keys.filter { $0.hasPrefix("m") }; heldLock.unlock()
    let src = CGEventSource(stateID: .privateState)
    for c in Set(modifierKeyCodes + keys) {
        let u = CGEvent(keyboardEventSource: src, virtualKey: c, keyDown: false); u?.flags = []; post(u)
    }
    let at = CGEvent(source: nil)?.location ?? .zero
    if mice.contains("mL") || CGEventSource.buttonState(.hidSystemState, button: .left) {
        post(CGEvent(mouseEventSource: src, mouseType: .leftMouseUp, mouseCursorPosition: at, mouseButton: .left))
    }
    if mice.contains("mR") || CGEventSource.buttonState(.hidSystemState, button: .right) {
        post(CGEvent(mouseEventSource: src, mouseType: .rightMouseUp, mouseCursorPosition: at, mouseButton: .right))
    }
    heldLock.lock(); held.removeAll(); heldLock.unlock()
    FileHandle.standardError.write("jarvis-helper: released all (\(reason))\n".data(using: .utf8)!)
}

/// For input commands: signals release before exiting, and the watchdog runs until the command ends.
var signalSources: [DispatchSourceSignal] = []
var watchdog: DispatchSourceTimer?

func guardInput() {
    for sig in [SIGTERM, SIGINT, SIGHUP] {
        signal(sig, SIG_IGN)
        let src = DispatchSource.makeSignalSource(signal: sig, queue: .global())
        src.setEventHandler { releaseAll("signal \(sig)"); exit(128 + sig) }
        src.resume()
        signalSources.append(src)
    }
    let parent = getppid()
    let t = DispatchSource.makeTimerSource(queue: .global())
    t.schedule(deadline: .now() + 0.2, repeating: 0.2)
    t.setEventHandler {
        // The agent that asked for this input is gone: nothing should go on being pressed for it.
        if getppid() != parent || kill(parent, 0) != 0 { releaseAll("agent gone"); exit(3) }
        heldLock.lock(); let oldest = held.values.min(); heldLock.unlock()
        if let o = oldest, Date().timeIntervalSince(o) > 2 { releaseAll("held for two seconds") }
    }
    t.resume()
    watchdog = t
}

/// Set when a step used a modifier (a shortcut, or Shift for a capital).
var usedModifiers = false

/// The finally-path of every input command: whatever this call pressed is released before it answers, and a step that
/// used a modifier always lets go of every modifier, whatever the system's own keyboard state made of its flags.
func endInput() {
    heldLock.lock(); let any = !held.isEmpty; heldLock.unlock()
    if any || usedModifiers { releaseAll(any ? "end of step" : "modifiers used") }
    usedModifiers = false
    watchdog?.cancel()
}

func click(_ x: Double, _ y: Double, right: Bool, count: Int) {
    let p = CGPoint(x: x, y: y)
    let (down, up, btn): (CGEventType, CGEventType, CGMouseButton) = right ? (.rightMouseDown, .rightMouseUp, .right) : (.leftMouseDown, .leftMouseUp, .left)
    post(CGEvent(mouseEventSource: eventSource, mouseType: .mouseMoved, mouseCursorPosition: p, mouseButton: btn))
    usleep(30_000)
    for i in 1...max(1, count) {
        let d = CGEvent(mouseEventSource: eventSource, mouseType: down, mouseCursorPosition: p, mouseButton: btn)
        d?.setIntegerValueField(.mouseEventClickState, value: Int64(i))
        post(d)
        let u = CGEvent(mouseEventSource: eventSource, mouseType: up, mouseCursorPosition: p, mouseButton: btn)
        u?.setIntegerValueField(.mouseEventClickState, value: Int64(i))
        post(u)
        usleep(40_000)
    }
}

let keyCodes: [String: CGKeyCode] = [
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13, "e": 14,
    "r": 15, "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25, "7": 26, "-": 27,
    "8": 28, "0": 29, "]": 30, "o": 31, "u": 32, "[": 33, "i": 34, "p": 35, "enter": 36, "l": 37, "j": 38, "'": 39,
    "k": 40, ";": 41, "\\": 42, ",": 43, "/": 44, "n": 45, "m": 46, ".": 47, "tab": 48, "space": 49, "`": 50,
    "backspace": 51, "delete": 51, "esc": 53, "forwarddelete": 117, "home": 115, "end": 119, "pageup": 116,
    "pagedown": 121, "left": 123, "right": 124, "down": 125, "up": 126,
    "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100, "f9": 101, "f10": 109,
    "f11": 103, "f12": 111,
]

/// The characters a key types, for keys that type one (letters, digits, Return, Tab, Delete, Esc, arrows).
func keyCharacter(_ name: String, shifted: Bool) -> Character? {
    let special: [String: UInt32] = ["enter": 0x0D, "tab": 0x09, "space": 0x20, "backspace": 0x08, "delete": 0x08, "esc": 0x1B,
                                     "forwarddelete": 0xF728, "left": 0xF702, "right": 0xF703, "up": 0xF700, "down": 0xF701,
                                     "home": 0xF729, "end": 0xF72B, "pageup": 0xF72C, "pagedown": 0xF72D]
    if let v = special[name], let sc = Unicode.Scalar(v) { return Character(sc) }
    if name.count == 1, let c = name.first { return shifted ? Character(c.uppercased()) : c }
    return nil
}

func key(_ combo: String) {
    var flags: CGEventFlags = []
    var code: CGKeyCode?
    var name = ""
    for part in combo.lowercased().split(separator: "+").map(String.init) {
        switch part {
        case "cmd": flags.insert(.maskCommand)
        case "ctrl": flags.insert(.maskControl)
        case "alt": flags.insert(.maskAlternate)
        case "shift": flags.insert(.maskShift)
        case "fn": flags.insert(.maskSecondaryFn)
        default: code = keyCodes[part]; name = part
        }
    }
    guard let c = code else { fail("Unknown key in \"\(combo)\".") }
    // Flags only when there are modifiers, and the key's characters on the event, as a real keyboard sends them: apps
    // drop a plain key (Delete, a letter) that carries no characters.
    let d = CGEvent(keyboardEventSource: eventSource, virtualKey: c, keyDown: true)
    let u = CGEvent(keyboardEventSource: eventSource, virtualKey: c, keyDown: false)
    d?.flags = flags; u?.flags = flags
    if !flags.isEmpty { usedModifiers = true }
    if let ch = keyCharacter(name, shifted: flags.contains(.maskShift)), flags.intersection([.maskCommand, .maskControl]).isEmpty {
        var units = Array(String(ch).utf16)
        d?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: &units)
        u?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: &units)
    }
    post(d); usleep(8_000); post(u)
}

/// US-layout keys for characters typed with Shift.
let shiftedKeys: [Character: String] = ["!": "1", "@": "2", "#": "3", "$": "4", "%": "5", "^": "6", "&": "7", "*": "8", "(": "9",
                                        ")": "0", "_": "-", "+": "=", "{": "[", "}": "]", "|": "\\", ":": ";", "\"": "'", "<": ",",
                                        ">": ".", "?": "/", "~": "`"]

/// One character as a keyboard sends it: its own key (Shift for capitals and symbols) with the character on the event.
/// A character no key types directly (an accent, an emoji) goes as text on a neutral key.
func typeChar(_ ch: Character, marked: Bool) {
    let send: (CGEvent?) -> Void = marked ? post : postUnmarked
    var code: CGKeyCode?
    var shift = false
    let lower = Character(ch.lowercased())
    if ch == " " { code = keyCodes["space"] }
    else if ch == "\t" { code = keyCodes["tab"] }
    else if ch == "\r" { code = keyCodes["enter"] }
    else if let c = keyCodes[String(lower)], String(lower).count == 1, ch.isASCII { code = c; shift = ch.isUppercase }
    else if let base = shiftedKeys[ch], let c = keyCodes[base] { code = c; shift = true }
    var units = Array(String(ch).utf16)
    let d = CGEvent(keyboardEventSource: eventSource, virtualKey: code ?? 0, keyDown: true)
    let u = CGEvent(keyboardEventSource: eventSource, virtualKey: code ?? 0, keyDown: false)
    d?.flags = shift ? .maskShift : []; u?.flags = shift ? .maskShift : []
    if shift { usedModifiers = true }
    d?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: &units)
    u?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: &units)
    send(d); usleep(6_000); send(u); usleep(10_000)
}

func typeText(_ text: String, marked: Bool = true) {
    for line in text.components(separatedBy: "\n").enumerated() {
        if line.offset > 0 { if marked { key("enter") } else { typeChar("\r", marked: false) }; usleep(20_000) }
        for ch in line.element { typeChar(ch, marked: marked) }
    }
}

func scroll(_ dx: Int32, _ dy: Int32) {
    post(CGEvent(scrollWheelEvent2Source: eventSource, units: .line, wheelCount: 2, wheel1: -dy, wheel2: -dx, wheel3: 0))
}

// ------------------------------------------------------------------ capture

func mainScreen() -> CGRect { CGDisplayBounds(CGMainDisplayID()) }

func capture(outPath: String, maxWidth: Int, format: String, hide: [String]) {
    guard CGPreflightScreenCaptureAccess() else {
        fail("macOS has not allowed screen recording for this program. Allow it in System Settings, Privacy & Security, Screen Recording.", code: 3)
    }
    let sem = DispatchSemaphore(value: 0)
    var result: [String: Any] = [:]
    var problem: String?
    Task.detached {
        do {
            let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
            guard let display = content.displays.first(where: { $0.displayID == CGMainDisplayID() }) ?? content.displays.first else {
                problem = "No display was found."; sem.signal(); return
            }
            let hidden = Set(hide.map { $0.lowercased() })
            let own = ProcessInfo.processInfo.processIdentifier
            let excluded = content.applications.filter {
                hidden.contains($0.applicationName.lowercased()) || $0.bundleIdentifier.hasPrefix("ai.ferratalabs.jarvis") || $0.processID == own
            }
            let filter = SCContentFilter(display: display, excludingApplications: excluded, exceptingWindows: [])
            let cfg = SCStreamConfiguration()
            let pts = mainScreen()
            let scale = min(1.0, Double(maxWidth) / Double(pts.width))
            cfg.width = Int(Double(pts.width) * scale)
            cfg.height = Int(Double(pts.height) * scale)
            cfg.showsCursor = true
            let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: cfg)
            let url = URL(fileURLWithPath: outPath) as CFURL
            let type = (format == "png" ? "public.png" : "public.jpeg") as CFString
            guard let dest = CGImageDestinationCreateWithURL(url, type, 1, nil) else { problem = "Could not write the picture."; sem.signal(); return }
            CGImageDestinationAddImage(dest, image, [kCGImageDestinationLossyCompressionQuality: 0.72] as CFDictionary)
            CGImageDestinationFinalize(dest)
            result = ["width": image.width, "height": image.height, "screen": ["w": Int(pts.width), "h": Int(pts.height)],
                      "hidden": excluded.map { $0.applicationName }]
        } catch {
            problem = "The screen could not be captured: \(error.localizedDescription)"
        }
        sem.signal()
    }
    sem.wait()
    if let p = problem { fail(p, code: 3) }
    out(result)
}

// ------------------------------------------------------------------ watch

final class WatchState {
    var record = false
    var captureText = false
    var lastEsc: TimeInterval = 0
    var lastMouseReport: TimeInterval = 0
    var lastMouse: CGPoint = .zero
    var typedCount = 0
    var typedText = ""
    var typedSecure = false
    var typedApp: String?
    var flushTimer: Timer?
}
let ws = WatchState()

func flushTyped() {
    guard ws.typedCount > 0 else { return }
    var e: [String: Any] = ["t": "typed", "chars": ws.typedCount, "secure": ws.typedSecure, "app": ws.typedApp as Any]
    if ws.captureText && !ws.typedSecure { e["text"] = ws.typedText }
    out(e)
    ws.typedCount = 0; ws.typedText = ""; ws.typedSecure = false
}

func comboName(_ ev: CGEvent) -> String? {
    let code = CGKeyCode(ev.getIntegerValueField(.keyboardEventKeycode))
    guard let name = keyCodes.first(where: { $0.value == code })?.key else { return nil }
    var parts: [String] = []
    if ev.flags.contains(.maskCommand) { parts.append("cmd") }
    if ev.flags.contains(.maskControl) { parts.append("ctrl") }
    if ev.flags.contains(.maskAlternate) { parts.append("alt") }
    if ev.flags.contains(.maskShift) { parts.append("shift") }
    parts.append(name == "delete" ? "backspace" : name)
    return parts.joined(separator: "+")
}

func handle(_ type: CGEventType, _ ev: CGEvent) {
    if ev.getIntegerValueField(.eventSourceUserData) == jarvisEventMarker { return }
    let now = Date().timeIntervalSince1970
    switch type {
    case .keyDown:
        let code = ev.getIntegerValueField(.keyboardEventKeycode)
        if code == 53 {
            if now - ws.lastEsc < 0.7 { out(["t": "stop"]); ws.lastEsc = 0 } else { ws.lastEsc = now }
        }
        out(["t": "input", "kind": "key"])
        guard ws.record else { return }
        let app = frontApp()?.localizedName
        let mods = ev.flags.intersection([.maskCommand, .maskControl])
        let special: Set<Int64> = [36, 48, 51, 53, 117, 123, 124, 125, 126, 115, 119, 116, 121]
        if !mods.isEmpty || special.contains(code) {
            flushTyped()
            if let c = comboName(ev) { out(["t": "shortcut", "combo": c, "app": app as Any]) }
        } else {
            ws.typedCount += 1
            ws.typedApp = app
            if IsSecureEventInputEnabled() { ws.typedSecure = true }
            if ws.captureText && !ws.typedSecure {
                var len = 0
                var buf = [UniChar](repeating: 0, count: 8)
                ev.keyboardGetUnicodeString(maxStringLength: 8, actualStringLength: &len, unicodeString: &buf)
                ws.typedText += String(utf16CodeUnits: buf, count: len)
            }
            ws.flushTimer?.invalidate()
            ws.flushTimer = Timer.scheduledTimer(withTimeInterval: 1.5, repeats: false) { _ in flushTyped() }
        }
    case .leftMouseDown, .rightMouseDown:
        out(["t": "input", "kind": "mouse"])
        guard ws.record else { return }
        flushTyped()
        let p = ev.location
        let el = elementAt(Double(p.x), Double(p.y))
        var e: [String: Any] = ["t": "click", "x": Int(p.x), "y": Int(p.y), "button": type == .rightMouseDown ? "right" : "left",
                                "app": frontApp()?.localizedName as Any]
        if let el = el { e["element"] = ["role": el["role"] ?? "", "label": el["label"] ?? ""] } else { e["element"] = NSNull() }
        out(e)
    default:
        // Real movement only: a few pixels at least, not the jitter of a hand resting on a trackpad.
        let p = ev.location
        let moved = hypot(p.x - ws.lastMouse.x, p.y - ws.lastMouse.y)
        if ws.lastMouse == .zero { ws.lastMouse = p; return }
        if moved >= 4 && now - ws.lastMouseReport > 0.3 { ws.lastMouseReport = now; ws.lastMouse = p; out(["t": "input", "kind": type == .mouseMoved ? "move" : "mouse"]) }
    }
}

var watchTap: CFMachPort?

func watch() {
    // A listen-only tap starts even without permission, and then macOS withholds keyboard events: Esc twice would
    // silently never arrive. Refuse unless the keyboard can really be heard (Input Monitoring or Accessibility).
    guard CGPreflightListenEventAccess() || AXIsProcessTrusted() else {
        fail("macOS has not allowed this program to watch the keyboard, so Esc twice could not stop it. Allow it in System Settings, Privacy & Security, Accessibility (or Input Monitoring).", code: 4)
    }
    ws.record = args.contains("--record")
    ws.captureText = args.contains("--capture-text")
    var mask: CGEventMask = 0
    for t: CGEventType in [.keyDown, .leftMouseDown, .rightMouseDown, .mouseMoved, .scrollWheel, .leftMouseDragged] {
        mask |= CGEventMask(1) << CGEventMask(t.rawValue)
    }
    let callback: CGEventTapCallBack = { _, type, event, _ in
        if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
            if let t = watchTap { CGEvent.tapEnable(tap: t, enable: true) }
        } else {
            handle(type, event)
        }
        return Unmanaged.passUnretained(event)
    }
    guard let tap = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap, options: .listenOnly,
                                      eventsOfInterest: mask, callback: callback, userInfo: nil) else {
        fail("macOS has not allowed this program to watch the keyboard and mouse. Allow it in System Settings, Privacy & Security, Accessibility (and Input Monitoring).", code: 4)
    }
    watchTap = tap
    let src = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
    CFRunLoopAddSource(CFRunLoopGetMain(), src, .commonModes)
    CGEvent.tapEnable(tap: tap, enable: true)
    if ws.record {
        NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main) { n in
            if let a = n.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication, let name = a.localizedName {
                flushTyped(); out(["t": "app", "app": name])
            }
        }
    }
    out(["t": "ready"])
    // Ends when standard input closes (Jarvis went away) so it never outlives Jarvis.
    FileHandle.standardInput.readabilityHandler = { h in
        if h.availableData.isEmpty { flushTyped(); exit(0) }
    }
    NSApplication.shared.setActivationPolicy(.prohibited)
    NSApplication.shared.run()
}

// ------------------------------------------------------------------ windows

final class OneShot: NSObject, NSApplicationDelegate {
    var start: (() -> Void)?
    func applicationDidFinishLaunching(_ n: Notification) { start?() }
}

func runApp(_ policy: NSApplication.ActivationPolicy, _ body: @escaping () -> Void) -> Never {
    let app = NSApplication.shared
    app.setActivationPolicy(policy)
    let d = OneShot()
    d.start = body
    app.delegate = d
    app.run()
    exit(0)
}

func readStdin() -> Data { FileHandle.standardInput.readDataToEndOfFile() }

var keep: [AnyObject] = []

func confirm() -> Never {
    guard let obj = try? JSONSerialization.jsonObject(with: readStdin()) as? [String: Any], let html = obj["html"] as? String else {
        fail("confirm needs {html} on standard input.")
    }
    let w = CGFloat((obj["width"] as? Double) ?? 460), h = CGFloat((obj["height"] as? Double) ?? 300)
    let timeout = (obj["timeoutSeconds"] as? Double) ?? 120
    runApp(.accessory) {
        let p = WebPanel(html: html, width: w, height: h, title: (obj["title"] as? String) ?? "Jarvis", floating: true)
        keep.append(p)
        var answered = false
        func answer(_ ok: Bool) { if answered { return }; answered = true; out(["ok": ok]); exit(0) }
        p.onMessage = { m in answer(m == "allow") }
        p.onClose = { answer(false) }
        p.show()
        // Unanswered means no.
        Timer.scheduledTimer(withTimeInterval: timeout, repeats: false) { _ in answer(false) }
    }
}

final class Overlay: NSView {
    var text = ""
    override func draw(_ r: NSRect) {
        let c = NSPoint(x: bounds.midX, y: bounds.height - 60)
        NSColor(calibratedWhite: 0.067, alpha: 1).setStroke()
        let ring = NSBezierPath(ovalIn: NSRect(x: c.x - 22, y: c.y - 22, width: 44, height: 44))
        ring.lineWidth = 3
        ring.stroke()
        let attrs: [NSAttributedString.Key: Any] = [.font: NSFont.systemFont(ofSize: 13, weight: .medium), .foregroundColor: NSColor.white]
        let s = NSAttributedString(string: text, attributes: attrs)
        let size = s.boundingRect(with: NSSize(width: 320, height: 200), options: [.usesLineFragmentOrigin])
        let box = NSRect(x: c.x - size.width / 2 - 10, y: c.y - 40 - size.height - 12, width: size.width + 20, height: size.height + 12)
        NSColor(calibratedWhite: 0.067, alpha: 1).setFill()
        NSBezierPath(rect: box).fill()
        s.draw(with: NSRect(x: box.minX + 10, y: box.minY + 6, width: size.width, height: size.height), options: [.usesLineFragmentOrigin])
    }
}

func point(_ x: Double, _ y: Double, _ text: String) -> Never {
    runApp(.accessory) {
        let screenH = NSScreen.screens.first?.frame.height ?? 900
        let w: CGFloat = 360, h: CGFloat = 200
        let win = NSWindow(contentRect: NSRect(x: CGFloat(x) - w / 2, y: screenH - CGFloat(y) - h + 60, width: w, height: h),
                           styleMask: [.borderless], backing: .buffered, defer: false)
        win.isOpaque = false
        win.backgroundColor = .clear
        win.ignoresMouseEvents = true
        win.level = .screenSaver
        let v = Overlay(frame: NSRect(x: 0, y: 0, width: w, height: h))
        v.text = text
        win.contentView = v
        win.orderFrontRegardless()
        keep.append(win)
        Timer.scheduledTimer(withTimeInterval: 3.5, repeats: false) { _ in exit(0) }
    }
}

final class Renderer: NSObject, WKNavigationDelegate {
    let web: WKWebView
    let outPath: String
    init(html: String, width: CGFloat, height: CGFloat, outPath: String, base: URL) {
        web = WKWebView(frame: NSRect(x: 0, y: 0, width: width, height: height))
        self.outPath = outPath
        super.init()
        web.navigationDelegate = self
        if html.hasPrefix("http://127.0.0.1:") { web.load(URLRequest(url: URL(string: html)!)) }
        else { web.loadFileURL(URL(fileURLWithPath: html), allowingReadAccessTo: base) }
    }
    func webView(_ w: WKWebView, didFinish n: WKNavigation!) {
        DispatchQueue.main.asyncAfter(deadline: .now() + (num(opt("--wait")) ?? 0.6)) {
            let cfg = WKSnapshotConfiguration()
            w.takeSnapshot(with: cfg) { image, error in
                guard let img = image, let tiff = img.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
                      let png = rep.representation(using: .png, properties: [:]) else { fail("Render failed: \(error?.localizedDescription ?? "no image")") }
                try? png.write(to: URL(fileURLWithPath: self.outPath))
                out(["ok": true, "out": self.outPath]); exit(0)
            }
        }
    }
}

func render() -> Never {
    guard let html = opt("--html"), let o = opt("--out") else { fail("render needs --html and --out.") }
    let w = CGFloat(num(opt("--width")) ?? 1280), h = CGFloat(num(opt("--height")) ?? 900)
    runApp(.prohibited) {
        let base = URL(fileURLWithPath: html).deletingLastPathComponent().deletingLastPathComponent()
        let win = NSWindow(contentRect: NSRect(x: -10000, y: -10000, width: w, height: h), styleMask: [.borderless], backing: .buffered, defer: false)
        let r = Renderer(html: html, width: w, height: h, outPath: o, base: base)
        win.contentView = r.web
        keep.append(win); keep.append(r)
    }
}

func listen() -> Never {
    guard let o = opt("--out") else { fail("listen needs --out.") }
    let maxSeconds = num(opt("--max-seconds")) ?? 30
    let rec = VoiceRecorder(url: URL(fileURLWithPath: o))
    guard rec.start() else { fail("The microphone could not be opened. Allow it in System Settings, Privacy & Security, Microphone.", code: 5) }
    out(["t": "listening"])
    let done = DispatchSemaphore(value: 0)
    DispatchQueue.global().async { _ = readStdin(); done.signal() }
    _ = done.wait(timeout: .now() + maxSeconds)
    rec.stop()
    out(["ok": true, "out": o]); exit(0)
}

// ------------------------------------------------------------------ checks

func transcribeFile(_ path: String) -> Never {
    let done = DispatchSemaphore(value: 0)
    var result: [String: Any] = [:]
    SFSpeechRecognizer.requestAuthorization { st in
        guard st == .authorized else { result = ["error": "Speech recognition is not allowed for this program (status \(st.rawValue))."]; done.signal(); return }
        guard let rec = SFSpeechRecognizer(locale: Locale(identifier: "en-US")), rec.isAvailable else { result = ["error": "No recognizer."]; done.signal(); return }
        let req = SFSpeechURLRecognitionRequest(url: URL(fileURLWithPath: path))
        req.requiresOnDeviceRecognition = true
        req.shouldReportPartialResults = false
        _ = rec.recognitionTask(with: req) { res, err in
            if let res = res, res.isFinal { result = ["text": res.bestTranscription.formattedString, "onDevice": true]; done.signal() }
            else if let err = err { result = ["error": err.localizedDescription]; done.signal() }
        }
    }
    _ = done.wait(timeout: .now() + 30)
    let final: [String: Any] = result.isEmpty ? ["error": "timed out"] : result
    out(final)
    exit(result["error"] == nil ? 0 : 1)
}

func postUnmarked(_ e: CGEvent?) { e?.post(tap: .cghidEventTap) }

func simulatePerson(_ a: [String]) -> Never {
    switch a[0] {
    case "esc2":
        for _ in 0..<2 {
            postUnmarked(CGEvent(keyboardEventSource: nil, virtualKey: 53, keyDown: true))
            postUnmarked(CGEvent(keyboardEventSource: nil, virtualKey: 53, keyDown: false))
            usleep(150_000)
        }
    case "mouse":
        let p = CGEvent(source: nil)?.location ?? .zero
        postUnmarked(CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: CGPoint(x: p.x + 24, y: p.y + 18), mouseButton: .left))
    case "hotkey-tap", "hotkey-hold":
        let flags: CGEventFlags = [.maskControl, .maskAlternate]
        // The hotkey carries Jarvis's marker, so a live task's pause ignores it.
        let d = CGEvent(keyboardEventSource: nil, virtualKey: 49, keyDown: true); d?.flags = flags; post(d)
        usleep(a.count > 1 ? UInt32((Double(a[1]) ?? 1.5) * 1_000_000) : (a[0] == "hotkey-hold" ? 1_500_000 : 120_000))
        let u = CGEvent(keyboardEventSource: nil, virtualKey: 49, keyDown: false); u?.flags = flags; post(u)
        // The flags on these events can leave Control and Option held for the whole Mac: let go of them.
        releaseAll("hotkey check")
    case "type":
        // Typing as the person would: unmarked keystrokes carrying the text.
        guard a.count >= 2 else { fail("type needs text.") }
        typeText(a[1...].joined(separator: " "), marked: false)
        if usedModifiers { releaseAll("typing check used Shift") }
    case "enter":
        var cr = Array("\r".utf16)
        let d = CGEvent(keyboardEventSource: nil, virtualKey: 36, keyDown: true), u = CGEvent(keyboardEventSource: nil, virtualKey: 36, keyDown: false)
        d?.keyboardSetUnicodeString(stringLength: 1, unicodeString: &cr); u?.keyboardSetUnicodeString(stringLength: 1, unicodeString: &cr)
        postUnmarked(d); usleep(6_000); postUnmarked(u)
    case "click":
        guard a.count >= 3, let x = Double(a[1]), let y = Double(a[2]) else { fail("click needs X Y.") }
        let p = CGPoint(x: x, y: y)
        postUnmarked(CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: p, mouseButton: .left)); usleep(80_000)
        postUnmarked(CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: p, mouseButton: .left)); usleep(60_000)
        postUnmarked(CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: p, mouseButton: .left))
    default: fail("Unknown: \(a[0]).")
    }
    usleep(100_000)
    out(["ok": true]); exit(0)
}

/// The front window's unsaved-changes mark: the AXDocumentEdited-style attribute where an app gives one, else the
/// close button's edited state, else the "Edited" mark macOS adds to the title. Nil when none can be read.
func frontEdited() -> Bool? {
    guard let app = frontApp() else { return nil }
    let ax = AXUIElementCreateApplication(app.processIdentifier)
    var w: CFTypeRef?
    guard AXUIElementCopyAttributeValue(ax, kAXFocusedWindowAttribute as CFString, &w) == .success, let win = w else { return nil }
    let window = win as! AXUIElement
    var v: CFTypeRef?
    if AXUIElementCopyAttributeValue(window, "AXDocumentEdited" as CFString, &v) == .success, let b = v as? Bool { return b }
    var close: CFTypeRef?
    if AXUIElementCopyAttributeValue(window, kAXCloseButtonAttribute as CFString, &close) == .success, let c = close {
        var e: CFTypeRef?
        if AXUIElementCopyAttributeValue(c as! AXUIElement, "AXEdited" as CFString, &e) == .success, let b = e as? Bool { return b }
    }
    var t: CFTypeRef?
    if AXUIElementCopyAttributeValue(window, kAXTitleAttribute as CFString, &t) == .success, let title = t as? String {
        return title.hasSuffix("Edited") || title.contains("\u{2014} Edited")
    }
    return nil
}

// ------------------------------------------------------------------ main

guard let cmd = args.first else { fail("Usage: jarvis-helper <command>. See the comment at the top of this file.") }
switch cmd {
case "check":
    out(["accessibility": AXIsProcessTrusted(), "screen": CGPreflightScreenCaptureAccess(), "secureInput": IsSecureEventInputEnabled()])
case "front":
    if let a = frontApp() { out(["app": a.localizedName ?? "", "bundleId": a.bundleIdentifier as Any, "pid": Int(a.processIdentifier)]) }
    else { out(["app": NSNull()]) }
case "transcribe":
    // For checks: a recording through the same on-device recognition the menu bar app uses for push to talk.
    guard args.count >= 2 else { fail("transcribe needs a file.") }
    transcribeFile(args[1])
case "simulate-person":
    // For checks only: keyboard and mouse events WITHOUT Jarvis's marker, as if the person touched them, to show that
    // Esc twice stops a live task and that moving the mouse pauses it. They can only stop or pause Jarvis.
    guard args.count >= 2 else { fail("simulate-person needs esc2, mouse, hotkey-tap or click X Y.") }
    simulatePerson(Array(args.dropFirst()))
case "request-screen":
    // Shows macOS's own Screen Recording prompt the first time; afterwards macOS answers without asking.
    out(["screen": CGRequestScreenCaptureAccess()])
case "request-accessibility":
    // Shows macOS's own Accessibility prompt, which offers to open System Settings.
    let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
    out(["accessibility": AXIsProcessTrustedWithOptions(opts)])
case "windows-by-app":
    // The normal windows on screen, counted by the application that owns them. Never a title.
    let all = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []
    var counts: [String: Int] = [:]
    for w in all where (w[kCGWindowLayer as String] as? Int) == 0 {
        if let owner = w[kCGWindowOwnerName as String] as? String, !owner.isEmpty { counts[owner, default: 0] += 1 }
    }
    out(["windows": counts.sorted { $0.key < $1.key }.map { ["app": $0.key, "count": $0.value] }])
case "windows-of":
    // For checks: the on-screen windows of one process, by layer and frame. Never a window's title.
    guard args.count >= 2, let pid = Int(args[1]) else { fail("windows-of needs a process id.") }
    let list = (CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]]) ?? []
    let mine = list.filter { ($0[kCGWindowOwnerPID as String] as? Int) == pid }.map { w -> [String: Any] in
        let b = (w[kCGWindowBounds as String] as? [String: Any]) ?? [:]
        return ["layer": w[kCGWindowLayer as String] ?? 0, "x": b["X"] ?? 0, "y": b["Y"] ?? 0, "w": b["Width"] ?? 0, "h": b["Height"] ?? 0]
    }
    out(["windows": mine])
case "running":
    out(["apps": NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular }.compactMap { $0.localizedName }])
case "screen":
    let s = mainScreen(); out(["w": Int(s.width), "h": Int(s.height)])
case "capture":
    guard let o = opt("--out") else { fail("capture needs --out.") }
    capture(outPath: o, maxWidth: Int(num(opt("--max-width")) ?? 1280), format: opt("--format") ?? "jpeg", hide: opts("--hide"))
case "elements":
    guard AXIsProcessTrusted() else { fail("Accessibility is not allowed for this program.", code: 4) }
    out(["elements": elements(max: Int(num(opt("--max")) ?? 150))])
case "element-at":
    guard args.count >= 3, let x = num(args[1]), let y = num(args[2]) else { fail("element-at needs X Y.") }
    out(["element": elementAt(x, y) as Any])
case "front-window":
    // The front app's focused window: its title and, where the app says, the document or folder it shows.
    guard let app = frontApp() else { out(["app": NSNull()]); exit(0) }
    let ax = AXUIElementCreateApplication(app.processIdentifier)
    var w: CFTypeRef?
    AXUIElementCopyAttributeValue(ax, kAXFocusedWindowAttribute as CFString, &w)
    var title: CFTypeRef?, doc: CFTypeRef?
    if let w = w { AXUIElementCopyAttributeValue(w as! AXUIElement, kAXTitleAttribute as CFString, &title); AXUIElementCopyAttributeValue(w as! AXUIElement, kAXDocumentAttribute as CFString, &doc) }
    out(["app": app.localizedName ?? "", "title": (title as? String) ?? "", "document": (doc as? String) ?? ""] as [String: Any])
case "focused":
    out(focused())
case "click":
    guard AXIsProcessTrusted() else { fail("Accessibility is not allowed for this program.", code: 4) }
    guard args.count >= 3, let x = num(args[1]), let y = num(args[2]) else { fail("click needs X Y.") }
    guardInput(); defer { endInput() }
    click(x, y, right: opt("--button") == "right", count: Int(num(opt("--count")) ?? 1)); endInput(); out(["ok": true])
case "type":
    guard AXIsProcessTrusted() else { fail("Accessibility is not allowed for this program.", code: 4) }
    let text = String(data: readStdin(), encoding: .utf8) ?? ""
    guardInput()
    typeText(text); endInput(); out(["ok": true])
case "key":
    guard AXIsProcessTrusted() else { fail("Accessibility is not allowed for this program.", code: 4) }
    guard args.count >= 2 else { fail("key needs a combination.") }
    guardInput()
    key(args[1]); endInput(); out(["ok": true])
case "scroll":
    guard AXIsProcessTrusted() else { fail("Accessibility is not allowed for this program.", code: 4) }
    guard args.count >= 3, let dx = num(args[1]), let dy = num(args[2]) else { fail("scroll needs DX DY.") }
    guardInput()
    scroll(Int32(dx), Int32(dy)); endInput(); out(["ok": true])
case "release-all":
    // Lets go of every modifier, key and mouse button; presses nothing. Safe to call at any time.
    releaseAll(args.count >= 2 ? args[1] : "asked"); out(["ok": true])
case "front-edited":
    // Whether the front window shows unsaved changes. Only the yes or no leaves this process, never the title.
    out(["edited": frontEdited() as Any])
case "point":
    guard args.count >= 4, let x = num(args[1]), let y = num(args[2]) else { fail("point needs X Y TEXT.") }
    point(x, y, args[3])
case "target":
    guard let n = opt("--app") else { fail("target needs --app.") }
    target(n)
case "window-capture":
    guard let p = opt("--pid").flatMap({ Int($0) }), let w = opt("--window").flatMap({ Int($0) }), let o = opt("--out") else { fail("window-capture needs --pid, --window and --out.") }
    windowCapture(pid: p, window: w, outPath: o, maxWidth: Int(num(opt("--max-width")) ?? 1280), thumb: opt("--thumb"))
case "window-elements":
    guard AXIsProcessTrusted() else { fail("Accessibility is not allowed for this program.", code: 4) }
    guard let p = opt("--pid").flatMap({ Int32($0) }) else { fail("window-elements needs --pid.") }
    out(["elements": windowElements(pid: p, max: Int(num(opt("--max")) ?? 200))])
case "ax-press": axPress(readAsk())
case "ax-set": axSet(readAsk())
case "ax-menu": axMenu(readAsk())
case "raise":
    guard AXIsProcessTrusted() else { fail("Accessibility is not allowed for this program.", code: 4) }
    guard let p = opt("--pid").flatMap({ Int32($0) }) else { fail("raise needs --pid.") }
    bringForward(p)
case "watch": watch()
case "confirm": confirm()
case "render": render()
case "listen": listen()
default: fail("Unknown command \"\(cmd)\".")
}
