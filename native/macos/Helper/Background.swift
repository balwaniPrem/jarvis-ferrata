// Working in an application without the person's mouse, keyboard or front window: its window found by application,
// pictured on its own even behind others, and its controls used through accessibility. Nothing here posts an event.
//
//   target --app NAME              the application's main window: pid, number, frame, whether it is in front. No title.
//   window-capture --pid P --window N --out F [--max-width N] [--thumb F]
//   window-elements --pid P [--max N]      the elements of that window, each with its path
//   ax-press | ax-set | ax-menu    what to act on, as JSON on standard input (never in the arguments)
//   raise --pid P                  bring an application to the front (a borrowed screen, and giving it back)
//
// A press names an element by its path AND by the role and label the gate judged. When what is at that path is something
// else by now, nothing is pressed. Jarvis's own windows are refused here too: a press there could answer its own question.
import AppKit
import ApplicationServices
import ScreenCaptureKit

func isJarvis(_ a: NSRunningApplication) -> Bool { (a.bundleIdentifier ?? "").hasPrefix("ai.ferratalabs.jarvis") || a.localizedName == "Jarvis" }

/// The running application people mean by a name: exact first, then "Word" for "Microsoft Word". Ones with windows first.
func runningApp(_ name: String) -> NSRunningApplication? {
    let want = name.lowercased().replacingOccurrences(of: ".app", with: "").trimmingCharacters(in: .whitespaces)
    let all = NSWorkspace.shared.runningApplications.filter { $0.activationPolicy != .prohibited && $0.localizedName != nil }
    let ordered = all.filter { $0.activationPolicy == .regular } + all.filter { $0.activationPolicy != .regular }
    return ordered.first { $0.localizedName!.lowercased() == want } ?? ordered.first { $0.localizedName!.lowercased().hasSuffix(" " + want) }
        ?? ordered.first { ($0.bundleURL?.deletingPathExtension().lastPathComponent.lowercased() ?? "") == want }
}

func axApp(_ pid: pid_t) -> AXUIElement {
    let root = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(root, 1.0)
    return root
}

/// The window an application would work in: the one with its focus, else its main one, else its first. A minimized one last.
func mainWindow(_ root: AXUIElement) -> AXUIElement? {
    for name in [kAXFocusedWindowAttribute, kAXMainWindowAttribute] {
        if let w = attr(root, name) { let el = w as! AXUIElement; if str(el, kAXRoleAttribute) == "AXWindow" || str(el, kAXRoleAttribute) == "AXSheet" { return el } }
    }
    let all = (attr(root, kAXWindowsAttribute) as? [AXUIElement]) ?? []
    return all.first { (attr($0, kAXMinimizedAttribute) as? Bool) != true } ?? all.first
}

/// The system's number for that window, by its process and frame (accessibility gives no number). Titles are never read.
func windowNumber(_ pid: pid_t, _ f: CGRect?) -> (Int, CGRect)? {
    let list = (CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []
    var best: (Int, CGRect, Double)?
    for w in list where (w[kCGWindowOwnerPID as String] as? Int) == Int(pid) && (w[kCGWindowLayer as String] as? Int) == 0 {
        guard let n = w[kCGWindowNumber as String] as? Int, let d = w[kCGWindowBounds as String] as? NSDictionary, let b = CGRect(dictionaryRepresentation: d), b.width > 60, b.height > 40 else { continue }
        let onScreen = (w[kCGWindowIsOnscreen as String] as? Bool) == true
        // Nearest frame when there is one to match, else the largest on screen.
        var score: Double
        if let f = f {
            let place: CGFloat = abs(b.minX - f.minX) + abs(b.minY - f.minY)
            let size: CGFloat = abs(b.width - f.width) + abs(b.height - f.height)
            score = -Double(place + size)
        } else {
            score = Double(b.width * b.height)
            if onScreen { score += 1e9 }
        }
        if best == nil || score > best!.2 { best = (n, b, score) }
    }
    guard let b = best, f == nil || b.2 > -24 else { return nil }
    return (b.0, b.1)
}

func target(_ name: String) {
    guard let a = runningApp(name), !isJarvis(a) else { out(["app": NSNull()]); return }
    let pid = a.processIdentifier
    let win = AXIsProcessTrusted() ? mainWindow(axApp(pid)) : nil
    let f = win.flatMap(frame)
    // With accessibility and no window there is none: the windows macOS lists besides are the application's own furniture.
    let found = AXIsProcessTrusted() && win == nil ? nil : windowNumber(pid, f)
    let r = f ?? found?.1
    var o: [String: Any] = ["app": a.localizedName ?? name, "pid": Int(pid), "inFront": frontApp()?.processIdentifier == pid, "window": found.map { $0.0 } as Any? ?? NSNull()]
    if let r = r { o["frame"] = ["x": Double(r.minX), "y": Double(r.minY), "w": Double(r.width), "h": Double(r.height)] }
    out(o)
}

func write(_ image: CGImage, _ path: String, quality: Double) -> Bool {
    guard let dest = CGImageDestinationCreateWithURL(URL(fileURLWithPath: path) as CFURL, "public.jpeg" as CFString, 1, nil) else { return false }
    CGImageDestinationAddImage(dest, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
    return CGImageDestinationFinalize(dest)
}

func scaled(_ image: CGImage, width: Int) -> CGImage? {
    let w = min(width, image.width), h = max(1, image.height * w / max(1, image.width))
    guard let c = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
    c.interpolationQuality = .medium
    c.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
    return c.makeImage()
}

func windowCapture(pid: Int, window: Int, outPath: String, maxWidth: Int, thumb: String?) {
    guard CGPreflightScreenCaptureAccess() else {
        fail("macOS has not allowed screen recording for this program. Allow it in System Settings, Privacy & Security, Screen Recording.", code: 3)
    }
    let sem = DispatchSemaphore(value: 0)
    var result: [String: Any] = [:]
    var problem: String?
    Task.detached {
        do {
            let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: false)
            guard let w = content.windows.first(where: { Int($0.windowID) == window && Int($0.owningApplication?.processID ?? -1) == pid }) else { problem = "That window is gone."; sem.signal(); return }
            let filter = SCContentFilter(desktopIndependentWindow: w)
            let cfg = SCStreamConfiguration()
            let scale = min(2.0, Double(maxWidth) / max(1, Double(w.frame.width)))
            cfg.width = max(1, Int(Double(w.frame.width) * scale)); cfg.height = max(1, Int(Double(w.frame.height) * scale))
            cfg.showsCursor = false
            cfg.ignoreShadowsSingleWindow = true
            let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: cfg)
            guard write(image, outPath, quality: 0.72) else { problem = "Could not write the picture."; sem.signal(); return }
            if let t = thumb, let s = scaled(image, width: 320) { _ = write(s, t, quality: 0.6) }
            result = ["width": image.width, "height": image.height, "screen": ["w": Double(w.frame.width), "h": Double(w.frame.height)]]
        } catch { problem = "The window could not be captured: \(error.localizedDescription)" }
        sem.signal()
    }
    if sem.wait(timeout: .now() + 8) == .timedOut { fail("The window could not be captured in time.", code: 3) }
    if let p = problem { fail(p, code: 3) }
    out(result)
}

let actionable: Set<String> = interesting.union(["AXRow", "AXOutlineRow", "AXToggle", "AXSwitch", "AXStepper", "AXDateField", "AXTimeField", "AXMenuBarItem"])

func windowElements(pid: pid_t, max: Int) -> [[String: Any]] {
    let root = axApp(pid)
    let name = NSRunningApplication(processIdentifier: pid)?.localizedName ?? ""
    // Applications built on Chromium keep their controls to themselves until asked.
    AXUIElementSetAttributeValue(root, "AXManualAccessibility" as CFString, kCFBooleanTrue)
    guard let win = mainWindow(root) else { return [] }
    var list: [[String: Any]] = []
    let deadline = Date().addingTimeInterval(3.0)
    var queue: [(AXUIElement, String, Int)] = [(win, "", 0)]
    var at = 0
    while at < queue.count, list.count < max, Date() < deadline {
        let (el, path, depth) = queue[at]; at += 1
        let role = str(el, kAXRoleAttribute)
        if actionable.contains(role), var d = describe(el, app: name), !(role == "AXStaticText" && (d["label"] as? String ?? "").isEmpty) {
            if (d["label"] as? String ?? "").isEmpty { d["label"] = innerLabel(el) }
            d["path"] = path
            list.append(d)
        }
        if depth < 40, let kids = attr(el, kAXChildrenAttribute) as? [AXUIElement] {
            for (i, k) in kids.enumerated().prefix(400) { queue.append((k, path.isEmpty ? "\(i)" : "\(path).\(i)", depth + 1)) }
        }
    }
    return list
}

/// The words inside a control that has no name of its own (a row, a web button): the first text in it.
func innerLabel(_ el: AXUIElement) -> String {
    var queue: [(AXUIElement, Int)] = [(el, 0)]
    var words: [String] = []
    while !queue.isEmpty, words.count < 3 {
        let (e, d) = queue.removeFirst()
        if d > 0, str(e, kAXSubroleAttribute) != "AXSecureTextField" {
            let role = str(e, kAXRoleAttribute)
            let t = role == "AXStaticText" ? str(e, kAXValueAttribute) : str(e, kAXDescriptionAttribute)
            if !t.isEmpty { words.append(t) }
        }
        if d < 4, let kids = attr(e, kAXChildrenAttribute) as? [AXUIElement] { for k in kids.prefix(12) { queue.append((k, d + 1)) } }
    }
    return clip(words.joined(separator: ", "), 80)
}

struct Ask { let pid: pid_t; let json: [String: Any] }
func readAsk() -> Ask {
    guard AXIsProcessTrusted() else { fail("Accessibility is not allowed for this program.", code: 4) }
    guard let j = try? JSONSerialization.jsonObject(with: readStdin()) as? [String: Any], let pid = j["pid"] as? Int else { fail("This needs what to act on, as JSON on standard input.") }
    guard let a = NSRunningApplication(processIdentifier: pid_t(pid)) else { fail("That application is not open any more.") }
    if isJarvis(a) { fail("Jarvis does not act in its own windows.") }
    return Ask(pid: pid_t(pid), json: j)
}

/// The element at a path, only when it is still the one that was judged: the same role and the same label.
func element(_ a: Ask) -> AXUIElement {
    guard let path = a.json["path"] as? String, let role = a.json["role"] as? String, let label = a.json["label"] as? String else { fail("The element to use was not named.") }
    guard var el = mainWindow(axApp(a.pid)) else { fail("That window is not open any more.") }
    for part in path.split(separator: ".") {
        guard let i = Int(part), let kids = attr(el, kAXChildrenAttribute) as? [AXUIElement], i < kids.count else { fail("The window changed since Jarvis looked, so nothing was done.") }
        el = kids[i]
    }
    guard let d = describe(el, app: "") else { fail("The window changed since Jarvis looked, so nothing was done.") }
    var now = d["label"] as? String ?? ""
    if now.isEmpty { now = innerLabel(el) }
    guard d["role"] as? String == role, now == label else { fail("The window changed since Jarvis looked, so nothing was done.") }
    if d["enabled"] as? Bool == false { fail("That control is not available right now.") }
    return el
}

func actions(_ el: AXUIElement) -> [String] {
    var names: CFArray?
    return AXUIElementCopyActionNames(el, &names) == .success ? (names as? [String]) ?? [] : []
}

func axPress(_ a: Ask) {
    let el = element(a)
    let can = actions(el)
    // A press, or what a row takes instead of one. "Confirm" is Return in a field, so it is never used here.
    for name in ["AXPress", "AXPick", "AXOpen", "AXShowMenu"] where can.contains(name) {
        let r = AXUIElementPerformAction(el, name as CFString)
        // A press that opens a window or a sheet can answer late: cannotComplete is not a refusal.
        if r == .success || r == .cannotComplete { out(["ok": true, "action": name]); return }
    }
    var settable = DarwinBoolean(false)
    if AXUIElementIsAttributeSettable(el, kAXSelectedAttribute as CFString, &settable) == .success, settable.boolValue,
       AXUIElementSetAttributeValue(el, kAXSelectedAttribute as CFString, kCFBooleanTrue) == .success { out(["ok": true, "action": "select"]); return }
    fail("That control does not take a press in the background.")
}

func axSet(_ a: Ask) {
    guard let text = a.json["text"] as? String else { fail("There is no text to put there.") }
    let how = (a.json["how"] as? String) ?? "replace"
    let el = element(a)
    if str(el, kAXSubroleAttribute) == "AXSecureTextField", a.json["secure"] as? Bool != true { fail("That is a password field.") }
    func settable(_ n: String) -> Bool { var s = DarwinBoolean(false); return AXUIElementIsAttributeSettable(el, n as CFString, &s) == .success && s.boolValue }
    let before = attr(el, kAXValueAttribute) as? String ?? ""
    func landed() -> Bool {
        // An application can say yes and change nothing: read it back. Nothing read leaves this process.
        for _ in 0..<5 {
            let now = attr(el, kAXValueAttribute) as? String ?? ""
            if text.isEmpty ? now.isEmpty || how != "replace" : now.contains(text.trimmingCharacters(in: .newlines)) && (how != "replace" || now.count <= text.count + 2) { return true }
            usleep(60_000)
        }
        return false
    }
    if how != "replace", settable(kAXSelectedTextAttribute) {
        if how == "append", settable(kAXSelectedTextRangeAttribute) {
            var end = CFRange(location: (before as NSString).length, length: 0)
            if let v = AXValueCreate(.cfRange, &end) { AXUIElementSetAttributeValue(el, kAXSelectedTextRangeAttribute as CFString, v) }
        }
        if AXUIElementSetAttributeValue(el, kAXSelectedTextAttribute as CFString, text as CFString) == .success, landed() { out(["ok": true]); return }
    }
    let now = attr(el, kAXValueAttribute) as? String ?? ""
    // The first way changed something we cannot recognize: stop rather than write it twice.
    if now != before { fail("The text may have gone in differently than asked. Look at the window before going on.") }
    // Without a cursor to use, adding to the end is the same text with more after it.
    guard how != "insert" || before.isEmpty else { fail("That field does not take text at its cursor in the background.") }
    guard settable(kAXValueAttribute) else { fail("That field does not take text in the background.") }
    let value = how == "replace" ? text : before + text
    guard AXUIElementSetAttributeValue(el, kAXValueAttribute as CFString, value as CFString) == .success, landed() else { fail("That field did not take the text in the background.") }
    out(["ok": true])
}

/// A menu item's name without its ellipsis, for matching what was asked.
func menuName(_ s: String) -> String { s.replacingOccurrences(of: "\u{2026}", with: "").replacingOccurrences(of: "...", with: "").trimmingCharacters(in: .whitespaces).lowercased() }

func axMenu(_ a: Ask) {
    guard let path = a.json["path"] as? [String], path.count >= 2 else { fail("menu needs the menu and the item.") }
    guard let bar = attr(axApp(a.pid), kAXMenuBarAttribute) else { fail("That application has no menu bar.") }
    var level = (attr(bar as! AXUIElement, kAXChildrenAttribute) as? [AXUIElement]) ?? []
    for (n, want) in path.enumerated() {
        let named = level.filter { !str($0, kAXTitleAttribute).isEmpty }
        // The whole name only: "Send" never matches "Send Again", so what runs is what was judged.
        let hits = named.filter { menuName(str($0, kAXTitleAttribute)) == menuName(want) }
        guard hits.count == 1 else {
            let names = named.map { str($0, kAXTitleAttribute) }.prefix(40).joined(separator: ", ")
            fail("\(hits.isEmpty ? "There is no" : "There is more than one") \"\(want)\"\(n > 0 ? " in \(path[n - 1])" : ""). There is: \(names)")
        }
        let el = hits[0]
        if n == path.count - 1 {
            if attr(el, kAXEnabledAttribute) as? Bool == false { fail("\"\(want)\" is not available right now.") }
            let kids = (attr(el, kAXChildrenAttribute) as? [AXUIElement]) ?? []
            if !kids.isEmpty { fail("\"\(want)\" is a menu of its own: name the item in it.") }
            let r = AXUIElementPerformAction(el, kAXPressAction as CFString)
            guard r == .success || r == .cannotComplete else { fail("That menu item could not be chosen in the background.") }
            out(["ok": true]); return
        }
        // An item's own menu is its one child.
        let menu = ((attr(el, kAXChildrenAttribute) as? [AXUIElement]) ?? []).first
        level = menu.flatMap { attr($0, kAXChildrenAttribute) as? [AXUIElement] } ?? []
    }
}

func bringForward(_ pid: pid_t) {
    guard let a = NSRunningApplication(processIdentifier: pid) else { fail("That application is not open any more.") }
    if a.isHidden { a.unhide() }
    let root = axApp(pid)
    if let w = mainWindow(root) { AXUIElementPerformAction(w, kAXRaiseAction as CFString) }
    let ok = AXUIElementSetAttributeValue(root, kAXFrontmostAttribute as CFString, kCFBooleanTrue) == .success
    out(["ok": a.activate(options: []) || ok])
}
