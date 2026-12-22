// Jarvis in the macOS menu bar. AppKit, WebKit and Carbon (for the hotkey) only, compiled with swiftc.
//
// It starts the program beside it (Contents/MacOS/jarvis-cli) as `jarvis agent` and talks to it one JSON line at a time
// (src/tray-agent.ts). The icon shows the state: idle, watching, listening, working, waiting for you. Hold the hotkey
// (Control-Option-Space) to talk, or choose "Ask Jarvis" and type. Confirm prompts open in a window of Jarvis's own
// that ignores any click Jarvis itself posted.
import AppKit
import AVFoundation
import Carbon.HIToolbox
import Speech
import WebKit

/// This Mac's own speech recognition, on the device: nothing leaves the Mac. Partial words arrive while the person
/// talks; when they let go of the hotkey, the last words are the request. Any reason it cannot run is said at once.
final class LocalSpeech {
    let mic = MicInput()
    var onHint: ((String) -> Void)?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private(set) var latest = ""
    private(set) var running = false
    private var finishing: ((String) -> Void)?
    var onPartial: ((String) -> Void)?

    /// Calls back with nil when listening started, or with the reason in plain words.
    func start(_ done: @escaping (String?) -> Void) {
        MicInput.permission { problem in
            if let problem = problem { done(problem); return }
            self.startRecognition(done)
        }
    }

    private func startRecognition(_ done: @escaping (String?) -> Void) {
        SFSpeechRecognizer.requestAuthorization { st in
            DispatchQueue.main.async {
                guard st == .authorized else {
                    done("Speech recognition is not allowed for Jarvis. Allow it in System Settings, Privacy & Security, Speech Recognition, or type below."); return
                }
                guard let rec = SFSpeechRecognizer(locale: Locale.current) ?? SFSpeechRecognizer(locale: Locale(identifier: "en-US")), rec.isAvailable else {
                    done("This Mac's speech recognition is not available right now. Type below instead."); return
                }
                guard rec.supportsOnDeviceRecognition else {
                    done("This Mac has no on-device speech model for its language yet. Turn on Dictation in System Settings, Keyboard, to download it, or type below."); return
                }
                let req = SFSpeechAudioBufferRecognitionRequest()
                req.requiresOnDeviceRecognition = true
                req.shouldReportPartialResults = true
                req.contextualStrings = ["Jarvis"]
                self.request = req
                self.latest = ""
                // Hold to talk: Jarvis is not speaking while the key is held, so no echo cancellation is needed here.
                self.mic.onBuffer = { b in req.append(b) }
                self.mic.onHint = { [weak self] t in self?.onHint?(t) }
                if let problem = self.mic.start(echoCancel: false, label: "hold") { done(problem); return }
                self.running = true
                self.task = rec.recognitionTask(with: req) { [weak self] res, _ in
                    guard let self = self, let res = res else { return }
                    let text = res.bestTranscription.formattedString, last = res.isFinal
                    DispatchQueue.main.async {
                        if !text.isEmpty { self.latest = text }
                        // The last words are in: the request goes at once.
                        if last, let f = self.finishing { self.finishing = nil; f(self.latest); return }
                        if self.running { self.onPartial?(text) }
                    }
                }
                done(nil)
            }
        }
    }

    /// Stop listening and hand back the words heard.
    func stop(_ final: @escaping (String) -> Void) {
        guard running else { final(""); return }
        running = false
        mic.stop()
        finishing = final
        request?.endAudio()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.7) { [weak self] in
            guard let self = self, let f = self.finishing else { return }
            self.finishing = nil
            self.task?.finish()
            f(self.latest)
        }
    }
}

final class Agent {
    let process = Process()
    private let input = Pipe()
    private let output = Pipe()
    private var buffer = Data()
    var onMessage: (([String: Any]) -> Void)?
    var onExit: (() -> Void)?

    init(cli: String) {
        process.executableURL = URL(fileURLWithPath: cli)
        process.arguments = ["agent"]
        process.standardInput = input
        process.standardOutput = output
        process.terminationHandler = { [weak self] _ in DispatchQueue.main.async { self?.onExit?() } }
        output.fileHandleForReading.readabilityHandler = { [weak self] h in
            let chunk = h.availableData
            DispatchQueue.main.async { self?.take(chunk) }
        }
    }
    func start() throws { try process.run() }
    private func take(_ chunk: Data) {
        buffer.append(chunk)
        while let nl = buffer.firstIndex(of: 0x0A) {
            let line = buffer.subdata(in: buffer.startIndex..<nl)
            buffer.removeSubrange(buffer.startIndex...nl)
            if let obj = try? JSONSerialization.jsonObject(with: line) as? [String: Any] { onMessage?(obj) }
        }
    }
    func send(_ cmd: [String: Any]) {
        guard process.isRunning, var data = try? JSONSerialization.data(withJSONObject: cmd) else { return }
        data.append(0x0A)
        input.fileHandleForWriting.write(data)
    }
    func close() { try? input.fileHandleForWriting.close() }
}

/// A window that shows a local page (setup) and sends any outside link to the browser.
final class PageWindow: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    let window: NSWindow
    let web: WKWebView
    var onClose: (() -> Void)?
    init(url: URL, title: String) {
        let config = WKWebViewConfiguration()
        let controller = WKUserContentController()
        config.userContentController = controller
        web = WKWebView(frame: NSRect(x: 0, y: 0, width: 780, height: 760), configuration: config)
        window = PersonOnlyWindow(contentRect: NSRect(x: 0, y: 0, width: 780, height: 760), styleMask: [.titled, .closable, .resizable, .miniaturizable], backing: .buffered, defer: false)
        super.init()
        controller.add(self, name: "jarvis")
        // On whichever Space the person is on, never somewhere else.
        window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        web.navigationDelegate = self
        web.uiDelegate = self
        window.title = title
        window.contentView = web
        window.isReleasedWhenClosed = false
        window.center()
        web.load(URLRequest(url: url))
    }
    func show() {
        NSApp.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
        window.orderFrontRegardless()
    }
    func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) {
        if (message.body as? String) == "close" { window.close(); onClose?() }
    }
    func load(_ url: URL) { web.load(URLRequest(url: url)) }
    func webView(_ w: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if let u = action.request.url, u.host != "127.0.0.1", u.scheme != "about" {
            NSWorkspace.shared.open(u); decisionHandler(.cancel); return
        }
        decisionHandler(.allow)
    }
    func webView(_ w: WKWebView, createWebViewWith c: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures f: WKWindowFeatures) -> WKWebView? {
        if let u = action.request.url { NSWorkspace.shared.open(u) }
        return nil
    }
}

final class PersonOnlyWindow: NSWindow {
    override func sendEvent(_ event: NSEvent) {
        if let cg = event.cgEvent, cg.getIntegerValueField(.eventSourceUserData) == jarvisEventMarker { return }
        super.sendEvent(event)
    }
}

var hotkeyPressed: ((EventTime) -> Void)?
var hotkeyReleased: ((EventTime) -> Void)?

@main
final class AppDelegate: NSObject, NSApplicationDelegate {
    var item: NSStatusItem!
    var agent: Agent!
    var status: [String: Any] = [:]
    var panels: [String: WebPanel] = [:]
    var setupWindow: PageWindow?
    var readyPanel: WebPanel?
    var jarvisPanel: WebPanel?
    /// The app the person was using before Jarvis came forward: it goes back in front when a task starts.
    var lastOtherApp: NSRunningApplication?
    let speech = LocalSpeech()
    var speechStopRequested = false
    let voice = VoiceSession()
    let rtAudio = RealtimeAudio()
    var island: Island?
    /// The person dragged the panel: it stays where they put it.
    var panelMoved = false
    var screenLocked = false
    /// Why the wake word could not start; it is not tried again until something changes.
    var wakeProblem: String?
    var wakeStarting = false
    var voicesSeen: (at: Date, all: [AVSpeechSynthesisVoice])?
    var hotkeyDownAt: EventTime?
    var holdTimer: Timer?
    /// The hotkey is being held for push to talk (listening began after the hold delay).
    var holding = false
    var wantsTalk = false
    var voiceGeneration = 0
    let checksMode = ProcessInfo.processInfo.environment["JARVIS_EVIDENCE"] == "1"
    var recorder: VoiceRecorder?
    var voiceDir: URL?
    var listening = false
    var shownState = ""
    var dockShown: Bool? = nil

    /// A Dock icon while setup is not finished or a permission is missing (or when the person wants one), so Jarvis is
    /// never invisible; menu bar only once it is ready.
    func applyDock(_ on: Bool) {
        guard on != dockShown else { return }
        dockShown = on
        NSApp.setActivationPolicy(on ? .regular : .accessory)
        appLog("dock \(on ? "shown" : "hidden")")
        if on, let w = setupWindow?.window, w.isVisible { NSApp.activate(ignoringOtherApps: true); w.makeKeyAndOrderFront(nil) }
    }
    var stepTimer: Timer?
    var stepped = false

    /// The icon for a state. Working steps the corners in and back about once a second, only while working, and is a
    /// still frame (corners stepped in) under Reduce Motion.
    func setIcon(_ state: String) {
        guard state != shownState else { return }
        shownState = state
        stepTimer?.invalidate(); stepTimer = nil
        if state == "working" {
            if NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
                item.button?.image = AppDelegate.icon("working", step: 1.2)
            } else {
                stepped = false
                item.button?.image = AppDelegate.icon("working")
                stepTimer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in
                    guard let self = self else { return }
                    self.stepped.toggle()
                    self.item.button?.image = AppDelegate.icon("working", step: self.stepped ? 1.2 : 0)
                }
            }
        } else {
            item.button?.image = AppDelegate.icon(state)
        }
    }

    static func main() {
        // For documentation: `Jarvis --render-icons <folder>` writes each state's icon as a PNG and exits.
        if let i = CommandLine.arguments.firstIndex(of: "--render-icons"), i + 1 < CommandLine.arguments.count {
            let dir = URL(fileURLWithPath: CommandLine.arguments[i + 1])
            for (s, step) in [("idle", 0.0), ("watching", 0.0), ("listening", 0.0), ("working", 0.0), ("working-stepped", 1.2), ("waiting", 0.0)] {
                let img = icon(s == "working-stepped" ? "working" : s, step: CGFloat(step))
                let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 72, pixelsHigh: 72, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
                NSGraphicsContext.saveGraphicsState()
                NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
                NSColor.white.setFill(); NSRect(x: 0, y: 0, width: 72, height: 72).fill()
                img.draw(in: NSRect(x: 0, y: 0, width: 72, height: 72))
                NSGraphicsContext.restoreGraphicsState()
                try? rep.representation(using: .png, properties: [:])?.write(to: dir.appendingPathComponent("icon-\(s).png"))
            }
            exit(0)
        }
        // For documentation and checks: `Jarvis --render-island <folder>` draws every state of the island and exits.
        if let i = CommandLine.arguments.firstIndex(of: "--render-island"), i + 1 < CommandLine.arguments.count {
            Island.render(to: URL(fileURLWithPath: CommandLine.arguments[i + 1]))
            exit(0)
        }
        // For the build: `Jarvis --render-app-icon <name>.iconset` writes the app icon at every size iconutil needs.
        if let i = CommandLine.arguments.firstIndex(of: "--render-app-icon"), i + 1 < CommandLine.arguments.count {
            let dir = URL(fileURLWithPath: CommandLine.arguments[i + 1])
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            for base in [16, 32, 128, 256, 512] {
                for scale in [1, 2] {
                    let name = scale == 1 ? "icon_\(base)x\(base).png" : "icon_\(base)x\(base)@2x.png"
                    try? appIconImage(pixels: base * scale).representation(using: .png, properties: [:])?.write(to: dir.appendingPathComponent(name))
                }
            }
            exit(0)
        }
        let app = NSApplication.shared
        let d = AppDelegate()
        app.delegate = d
        app.setActivationPolicy(.accessory)
        app.run()
    }

    func applicationDidFinishLaunching(_ n: Notification) {
        // Never two Jarvis apps at once, whatever their path or version. The same copy opened again hands over to the one
        // running and quits. A different copy (an older install, a test build) is asked to quit, and made to if it does not
        // within three seconds, before this one takes the hotkey; the panel then says so, once.
        var tookOver: String?
        let id = Bundle.main.bundleIdentifier ?? "ai.ferratalabs.jarvis"
        let mine = Bundle.main.bundleURL.resolvingSymlinksInPath().standardizedFileURL
        let others = NSWorkspace.shared.runningApplications.filter {
            $0.processIdentifier != getpid() && !$0.isTerminated &&
                ($0.bundleIdentifier == id || ($0.localizedName == "Jarvis" && ($0.bundleIdentifier ?? "").hasPrefix("ai.ferratalabs")))
        }
        if let other = others.first {
            let theirs = other.bundleURL?.resolvingSymlinksInPath().standardizedFileURL
            if theirs == mine && !checksMode, let url = other.bundleURL {
                appLog("another Jarvis is running from this copy (pid \(other.processIdentifier)); handing over")
                NSWorkspace.shared.openApplication(at: url, configuration: NSWorkspace.OpenConfiguration()) { _, _ in DispatchQueue.main.async { NSApp.terminate(nil) } }
                return
            }
            for o in others { appLog("another Jarvis is running (pid \(o.processIdentifier), \(o.bundleURL?.path ?? "unknown path")); asking it to quit"); o.terminate() }
            let deadline = Date().addingTimeInterval(3)
            while others.contains(where: { !$0.isTerminated }) && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.1)) }
            for o in others where !o.isTerminated { appLog("the other Jarvis (pid \(o.processIdentifier)) did not quit; ending it"); o.forceTerminate() }
            let paths = Set(others.compactMap { $0.bundleURL?.path }).sorted().joined(separator: ", ")
            tookOver = "Another copy of Jarvis was running (\(paths.isEmpty ? "unknown path" : paths)). Jarvis closed it so only one runs."
            appLog("took over from \(others.count) other Jarvis")
        }
        item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        setIcon("idle")
        item.button?.toolTip = "Jarvis"
        item.isVisible = true
        let cli = ProcessInfo.processInfo.environment["JARVIS_CLI"] ?? Bundle.main.bundleURL.appendingPathComponent("Contents/MacOS/jarvis-cli").path
        agent = Agent(cli: cli)
        agent.onMessage = { [weak self] m in self?.handle(m) }
        agent.onExit = { NSApp.terminate(nil) }
        buildMenu()
        registerHotkey()
        do { try agent.start() } catch {
            alert("Jarvis could not start", "The program inside the app is missing. Install Jarvis again.")
            NSApp.terminate(nil)
        }
        agent.send(["c": "hello"])
        if let note = tookOver { agent.send(["c": "notice", "text": note]) }
        appLog("launch version=\(Bundle.main.infoDictionary?["CFBundleShortVersionString"] ?? "?") checks=\(checksMode)")
        island = Island(onOpen: { [weak self] in appLog("island clicked"); self?.agent.send(["c": "panel", "focus": false]) },
                        onAnswer: { [weak self] id, ok in appLog("island answered"); self?.agent.send(["c": "confirm", "id": id, "ok": ok]) })
        island?.level = { [weak self] in guard let self = self else { return 0 }; return self.speech.running ? self.speech.mic.level : self.voice.mic.level }
        wireVoice()
        NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main) { [weak self] n in
            if let a = n.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication, a.processIdentifier != getpid() { self?.lastOtherApp = a }
        }
        lastOtherApp = NSWorkspace.shared.frontmostApplication.flatMap { $0.processIdentifier == getpid() ? nil : $0 }
        // The screens can change (a display connected, the notch's screen gone): keep the island in its place.
        NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) { [weak self] _ in self?.island?.place(); self?.placePanel() }
        // A locked or sleeping Mac listens to nobody.
        let far = DistributedNotificationCenter.default()
        far.addObserver(forName: Notification.Name("com.apple.screenIsLocked"), object: nil, queue: .main) { [weak self] _ in self?.screenLocked = true; self?.syncWake() }
        far.addObserver(forName: Notification.Name("com.apple.screenIsUnlocked"), object: nil, queue: .main) { [weak self] _ in self?.screenLocked = false; self?.wakeProblem = nil; self?.syncWake() }
        NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { [weak self] _ in self?.voice.stopWake(); self?.wakeProblem = nil; self?.syncWake() }
        // Once the menu bar has placed the icon: always show a window on launch.
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { [weak self] in self?.sendOpen(reason: "launch") }
    }
    func applicationWillTerminate(_ n: Notification) { agent?.send(["c": "quit"]); agent?.close() }

    /// Opened again from Applications, Spotlight or the Dock while running: show a window, never nothing.
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        sendOpen(reason: "reopen")
        return false
    }

    /// Ask the agent which window to show (setup, or the ready window), saying whether the menu bar icon can be seen.
    func sendOpen(reason: String) {
        let (visible, why) = iconVisibility()
        appLog("open reason=\(reason) icon_visible=\(visible) why=\(why)")
        agent.send(["c": "open", "iconVisible": visible, "reason": reason])
    }

    /// Whether the person can see the menu bar icon. A full menu bar on a Mac with a camera notch puts status items
    /// under the notch or drops them; macOS does not say so directly, so the icon's own window is checked.
    func iconVisibility() -> (Bool, String) {
        guard let button = item?.button, let win = button.window else { return (false, "no_window") }
        if !win.isVisible { return (false, "not_visible") }
        if !win.occlusionState.contains(.visible) { return (false, "occluded") }
        let f = win.frame
        guard let screen = NSScreen.screens.first(where: { $0.frame.intersects(f) }) else { return (false, "off_screen") }
        if f.maxX > screen.frame.maxX + 1 || f.minX < screen.frame.minX - 1 { return (false, "off_screen") }
        if #available(macOS 12.0, *), let left = screen.auxiliaryTopLeftArea, let right = screen.auxiliaryTopRightArea {
            // The notch is the gap between the two areas beside it.
            let notch = NSRect(x: left.maxX, y: left.minY, width: max(0, right.minX - left.maxX), height: left.height)
            if notch.width > 0, f.maxX > notch.minX, f.minX < notch.maxX { return (false, "notch") }
        }
        return (true, "ok")
    }

    // The Jarvis viewfinder, as a template image so macOS colors it for light and dark menu bars. The state changes the
    // viewfinder itself: idle is the corners only, dimmed; watching adds the center square outlined (Jarvis is on);
    // listening fills it; working steps the corners in and back; waiting fills the center and drops the top-right
    // corner (chosen over a dot: at 16 px a missing bracket reads, a dot does not).
    static func icon(_ state: String, step: CGFloat = 0) -> NSImage {
        let img = NSImage(size: NSSize(width: 18, height: 18), flipped: true) { _ in
            let origin = NSPoint(x: 1, y: 1), scale: CGFloat = 16.0 / 14.0
            switch state {
            case "idle":
                drawSeal(origin: origin, scale: scale, color: NSColor.black.withAlphaComponent(0.55), stroke: 1.25, center: .empty)
            case "listening":
                drawSeal(origin: origin, scale: scale, color: .black, center: .filled)
            case "working":
                drawSeal(origin: origin, scale: scale, color: .black, center: .outlined, step: step)
            case "waiting":
                drawSeal(origin: origin, scale: scale, color: .black, center: .filled, skipTopRight: true)
            default:
                drawSeal(origin: origin, scale: scale, color: .black, center: .outlined)
            }
            return true
        }
        img.isTemplate = true
        return img
    }

    func handle(_ m: [String: Any]) {
        switch m["t"] as? String {
        case "status":
            status = m
            applyDock((m["dock"] as? Bool) ?? false)
            updateIsland()
            syncWake()
            let state = listening ? "listening" : ((m["state"] as? String) ?? "idle")
            setIcon(state)
            item.button?.toolTip = "Jarvis: " + (((m["lines"] as? [String]) ?? []).first ?? state)
            buildMenu()
        case "confirm": showConfirm(m)
        case "question": askQuestion(m)
        case "open":
            guard let s = m["url"] as? String, let u = URL(string: s) else { return }
            if (m["window"] as? Bool) == true {
                readyPanel?.close(); readyPanel = nil
                jarvisPanel?.close(); jarvisPanel = nil
                if let existing = setupWindow, existing.window.isVisible { existing.load(u); existing.show() }
                else { setupWindow = PageWindow(url: u, title: "Jarvis"); setupWindow?.show() }
                appLog("window setup step=\((m["step"] as? Int) ?? 0) shown=\(setupWindow?.window.isVisible ?? false)")
            }
            else { NSWorkspace.shared.open(u) }
        case "say":
            if let t = m["text"] as? String { item.button?.toolTip = "Jarvis: \(t)" }
        case "panel": if let u = m["url"] as? String { showPanel(u, focus: (m["focus"] as? Bool) ?? false) }
        case "yield":
            // A task is starting: give the keyboard and the front back to the app the person was using.
            // The panel may hold the keyboard without Jarvis being active: hand both back.
            // Only then: when neither holds it, nothing of the person's is touched.
            jarvisPanel?.giveKeyboardBack()
            guard NSApp.isActive else { return }
            let front = NSWorkspace.shared.frontmostApplication.flatMap { $0.processIdentifier == getpid() ? nil : $0 } ?? lastOtherApp
            if let a = front, !a.isTerminated {
                if NSApp.isActive { NSApp.deactivate() }
                a.activate(options: [.activateAllWindows])
                appLog("task start: \(a.localizedName ?? "the person's app") has the keyboard; panel key=\(jarvisPanel?.panel.isKeyWindow ?? false)")
            }
        case "panel-close": tuck()
        case "listen": voice.setAsked((m["asked"] as? Bool) ?? false)
        case "speak-audio":
            voice.speakAudio(text: m["text"] as? String, pcm: (m["data"] as? String).flatMap { Data(base64Encoded: $0) }, last: (m["last"] as? Bool) ?? false)
        case "speak": if let t = m["text"] as? String { voice.speak(t) }
        case "stop-speaking": voice.stopSpeaking(reason: "stop")
        case "rt-ready":
            guard wantsTalk else { return }
            let rate = (m["rate"] as? Double) ?? 24000
            rtAudio.onChunk = { [weak self] d in self?.agent.send(["c": "rt-audio", "data": d.base64EncodedString()]) }
            if let problem = rtAudio.start(inputRate: rate) { appLog("realtime audio error"); agent.send(["c": "voice-error", "message": problem]) }
            else { appLog("listening start (realtime \(Int(rate)) Hz)") }
        case "rt-play": if let d = m["data"] as? String, let data = Data(base64Encoded: d) { rtAudio.play(data) }
        case "rt-flush": rtAudio.flush()
        case "eval": evaluate(m)
        case "state": reportState(m)
        case "voice-file": if let p = m["path"] as? String { appLog("voice file fed"); voice.feed(p) }
        case "voice-inject": if let p = m["path"] as? String, checksMode { appLog("voice inject (checks)"); voice.inject(p) }
        case "session-set": if (m["on"] as? Bool) == true { startSession(mic: (m["mic"] as? Bool) ?? true, source: (m["source"] as? String) ?? "check") } else { stopSession(source: "check") }
        case "restart": restartApp()
        case "bye": NSApp.terminate(nil)
        default: break
        }
    }

    func buildMenu() {
        let menu = NSMenu()
        for l in (status["lines"] as? [String]) ?? ["Starting"] { let i = NSMenuItem(title: l, action: nil, keyEquivalent: ""); i.isEnabled = false; menu.addItem(i) }
        menu.addItem(.separator())
        add(menu, "Ask Jarvis…", #selector(askJarvis), key: "j")
        let voice = (status["voice"] as? Bool) ?? false
        let ear = (status["wake"] as? Bool) ?? false
        let talk = NSMenuItem(title: voice ? (ear && wakeProblem == nil ? "Say \"Jarvis\", or hold Control-Option-Space" : "Hold Control-Option-Space to talk") : "Voice is off (turn it on in Settings)", action: nil, keyEquivalent: "")
        talk.isEnabled = false
        menu.addItem(talk)
        let modeItem = NSMenuItem(title: "Mode", action: nil, keyEquivalent: "")
        let modes = NSMenu()
        let cur = (status["mode"] as? String) ?? "dry"
        for (id, title) in [("dry", "Dry run: plan, act on nothing"), ("drive", "Drive: act, asking before anything consequential"), ("guide", "Guide: point and explain, never act")] {
            let i = NSMenuItem(title: title, action: #selector(setMode(_:)), keyEquivalent: "")
            i.target = self; i.representedObject = id; i.state = id == cur ? .on : .off
            modes.addItem(i)
        }
        modeItem.submenu = modes
        menu.addItem(modeItem)
        let watch = add(menu, "Watch my activity", #selector(toggleWatch))
        watch.state = ((status["watching"] as? Bool) ?? false) ? .on : .off
        add(menu, "Stop", #selector(stopTask), enabled: (status["working"] as? Bool) ?? false)
        add(menu, "Open dashboard", #selector(openDashboard), key: "d")
        add(menu, "Settings…", #selector(openSetup), key: ",")
        let wakeItem = add(menu, "Listen for \"Jarvis\"", #selector(toggleWake))
        wakeItem.state = ((status["wakeSetting"] as? Bool) ?? true) ? .on : .off
        let voiceMenu = NSMenu(title: "Jarvis's voice")
        let chosen = UserDefaults.standard.string(forKey: "JarvisVoice")
        let provider = (status["voiceOut"] as? String) ?? ""
        let macVoice = provider.isEmpty
        if voicesSeen == nil || Date().timeIntervalSince(voicesSeen!.at) > 60 { voicesSeen = (Date(), AVSpeechSynthesisVoice.speechVoices()) }
        let voices = voicesSeen!.all
        let best = VoicePick.best(voices.map { VoiceInfo(id: $0.identifier, name: $0.name, language: $0.language, quality: $0.quality.rawValue) })
        let automatic = add(voiceMenu, "Automatic: best British English\(best.map { " (\($0.name))" } ?? "")", #selector(selectVoice(_:)))
        automatic.state = chosen == nil && macVoice ? .on : .off
        func rows(_ list: [AVSpeechSynthesisVoice], _ into: NSMenu) {
            for v in list.sorted(by: { ($0.language, $0.name) < ($1.language, $1.name) }) {
                let quality = v.quality == .premium ? " · Premium" : v.quality == .enhanced ? " · Enhanced" : ""
                let row = add(into, v.name + " · " + v.language + quality, #selector(selectVoice(_:)))
                row.representedObject = v.identifier
                row.state = chosen == v.identifier && macVoice ? .on : .off
            }
        }
        rows(voices.filter { $0.language == "en-GB" }, voiceMenu)
        let more = NSMenuItem(title: "Other voices on this Mac", action: nil, keyEquivalent: ""), moreMenu = NSMenu()
        rows(voices.filter { $0.language != "en-GB" }, moreMenu)
        more.submenu = moreMenu
        voiceMenu.addItem(more)
        add(voiceMenu, "Get a better British voice…", #selector(getVoices))
        voiceMenu.addItem(.separator())
        // A provider's voice: the words of each reply go to that provider to be spoken.
        for v in (status["voiceOptions"] as? [[String: String]]) ?? [] {
            let row = add(voiceMenu, v["label"] ?? "", #selector(selectProviderVoice(_:)))
            row.representedObject = v["id"]
            row.state = provider == v["id"] ? .on : .off
        }
        let voiceChoice = NSMenuItem(title: "Jarvis's voice", action: nil, keyEquivalent: "")
        voiceChoice.submenu = voiceMenu
        menu.addItem(voiceChoice)
        let ind = add(menu, "Show the island at the top", #selector(toggleIndicator))
        ind.state = ((status["indicator"] as? String) ?? "auto") == "off" ? .off : .on
        let dockItem = add(menu, "Show Jarvis in the Dock", #selector(toggleDock))
        dockItem.state = ((status["showInDock"] as? Bool) ?? false) ? .on : .off
        menu.addItem(.separator())
        add(menu, "Bring Jarvis to your business", #selector(business))
        menu.addItem(.separator())
        add(menu, "Quit Jarvis", #selector(quit), key: "q")
        item.menu = menu
    }
    @objc func selectVoice(_ item: NSMenuItem) {
        if let id = item.representedObject as? String { UserDefaults.standard.set(id, forKey: "JarvisVoice") } else { UserDefaults.standard.removeObject(forKey: "JarvisVoice") }
        agent.send(["c": "voice-out", "id": ""])
    }
    @objc func selectProviderVoice(_ item: NSMenuItem) { if let id = item.representedObject as? String { agent.send(["c": "voice-out", "id": id]) } }
    /// macOS downloads its Enhanced and Premium voices from its own settings: no app can do it for the person.
    @objc func getVoices() {
        voicesSeen = nil
        if let u = URL(string: "x-apple.systempreferences:com.apple.Accessibility-Settings.extension?SpokenContent") { NSWorkspace.shared.open(u) }
    }
    @objc func toggleWake() { wakeProblem = nil; agent.send(["c": "wake", "on": !((status["wakeSetting"] as? Bool) ?? true)]) }
    @discardableResult func add(_ menu: NSMenu, _ title: String, _ action: Selector, enabled: Bool = true, key: String = "") -> NSMenuItem {
        let i = NSMenuItem(title: title, action: enabled ? action : nil, keyEquivalent: key)
        i.target = self; i.isEnabled = enabled
        menu.addItem(i)
        return i
    }

    @objc func setMode(_ s: NSMenuItem) { if let id = s.representedObject as? String { agent.send(["c": "mode", "mode": id]) } }
    @objc func toggleWatch() { agent.send(["c": "watch", "on": !((status["watching"] as? Bool) ?? false)]) }
    @objc func stopTask() { agent.send(["c": "stop"]) }
    @objc func openDashboard() { agent.send(["c": "dashboard"]) }
    @objc func openSetup() { agent.send(["c": "setup"]) }
    @objc func toggleIndicator() { agent.send(["c": "indicator", "value": ((status["indicator"] as? String) ?? "auto") == "off" ? "auto" : "off"]) }
    @objc func toggleDock() { agent.send(["c": "dock", "on": !((status["showInDock"] as? Bool) ?? false)]) }
    @objc func quit() { agent.send(["c": "quit"]) }
    // Static campaign labels only. No user, device or activity data.
    @objc func business() { if let u = URL(string: (status["businessUrl"] as? String) ?? "https://ferratalabs.ai/contact/?utm_source=jarvis&utm_medium=product&utm_campaign=parallax") { NSWorkspace.shared.open(u) } }

    /// The activity panel, dropped from the island: the request, what Jarvis sees and does as it happens, its questions, the
    /// result, and a box to type. It comes up over the person's work and leaves the keyboard where it is.
    func showPanel(_ url: String, focus: Bool) {
        // One window at a time.
        if let w = setupWindow?.window, w.isVisible { w.close(); setupWindow = nil; appLog("setup closed for the panel") }
        if let p = jarvisPanel {
            // Made already, open or tucked away: the page updates itself from data. Only a changed address loads again.
            if let u = URL(string: url), p.address != u { p.reload(u); appLog("panel address changed; loading the current one") }
            if !p.panel.isVisible {
                placePanel(); appLog("panel shown")
                p.web.evaluateJavaScript("typeof poll==='function'&&poll()", completionHandler: nil)
            }
            if !p.panel.isVisible || !focus { p.panel.orderFrontRegardless() }
            if focus { p.readyToType() }
            return
        }
        let w: CGFloat = 460, h: CGFloat = 224
        let p = WebPanel(html: url, width: w, height: h, title: "Jarvis", floating: true, quiet: true)
        p.name = "panel"
        p.mustHaveId = "modeChip"
        p.strip.onMoved = { [weak self] in self?.panelMoved = true }
        p.onMessage = { [weak self] msg in
            // Tucked away when the work is done; Close is the person's own, and ends a talk session too.
            if msg == "tuck" { self?.tuckWhenFree() }
            if msg == "close" { if self?.wantsTalk == true { self?.stopSession(source: "panel closed") }; self?.tuck() }
            // A click into one of its boxes, and out of it again.
            if msg == "keyboard" { self?.jarvisPanel?.takeKeyboard() }
            if msg == "keyboard-off" { self?.jarvisPanel?.giveKeyboardBack() }
            if msg.hasPrefix("height:"), let height = Double(msg.dropFirst(7)), height.isFinite,
               let window = self?.jarvisPanel?.panel, let screen = window.screen ?? NSScreen.main {
                var frame = window.frame
                let target = window.frameRect(forContentRect: NSRect(x: 0, y: 0, width: w, height: min(max(height, 150), screen.visibleFrame.height - 100))).height
                if abs(target - frame.height) > 1 {
                    frame.origin.y = max(screen.visibleFrame.minY, frame.maxY - target)
                    frame.size.height = target
                    window.setFrame(frame, display: true)
                }
            }
            if msg == "talk" { appLog("talk button"); self?.toggleSession(source: "talk") }
        }
        p.onClose = { [weak self] in
            if self?.wantsTalk == true { self?.stopSession(source: "panel closed") }
            self?.jarvisPanel = nil
        }
        jarvisPanel = p
        placePanel()
        p.panel.orderFrontRegardless()
        if focus { p.readyToType() }
        appLog("panel shown")
        // Never blank: if the page has not drawn in two seconds, say what is happening in plain text.
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self, weak p] in
            guard let self = self, let p = p, !p.loaded else { return }
            let lines = ((self.status["lines"] as? [String]) ?? ["Jarvis is starting"]).joined(separator: "\n")
            p.showFallback("Jarvis\n\n\(lines)\n\nThe panel is loading. Press Control-Option-Space or click Talk to speak.")
        }
    }

    /// Out of the way, still loaded: the next task shows it at once. Where the person dragged it is forgotten.
    func tuck() {
        guard let p = jarvisPanel, p.panel.isVisible else { return }
        p.giveKeyboardBack()
        p.panel.orderOut(nil)
        panelMoved = false
        appLog("panel tucked away")
    }

    /// After a task: not while the person's pointer is on it, or while something new is going on.
    func tuckWhenFree() {
        guard let p = jarvisPanel?.panel, p.isVisible else { return }
        let kind = island?.view.state.kind ?? "idle"
        guard ["idle", "done", "speaking"].contains(kind), !p.isKeyWindow else { return }
        if kind == "speaking" || p.frame.contains(NSEvent.mouseLocation) { DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in self?.tuckWhenFree() }; return }
        tuck()
    }

    /// Just under the island, unless the person dragged it somewhere.
    func placePanel() {
        guard let p = jarvisPanel?.panel, !panelMoved, let screen = Island.screen() else { return }
        let top = min(screen.visibleFrame.maxY - 6, (island?.window.isVisible ?? false) ? (island?.frame.minY ?? screen.frame.maxY) - 8 : screen.frame.maxY)
        let mid = island?.frame.midX ?? screen.frame.midX
        p.setFrameTopLeftPoint(NSPoint(x: mid - p.frame.width / 2, y: top))
    }

    // ---- the island
    func updateIsland() {
        guard let i = island else { return }
        var s = IslandState((status["island"] as? [String: Any]) ?? [:])
        if s.kind == "idle" && (voice.on || rtAudio.running || listening) { s.kind = "listening" }
        i.set(s)
        i.show(((status["indicator"] as? String) ?? "auto") != "off")
        placePanel()
    }

    // ---- "Jarvis": listening for its name whenever nothing else is using the microphone
    func syncWake() {
        let want = ((status["wake"] as? Bool) ?? false) && !screenLocked && !(voice.speaking && !voice.waking) && !wantsTalk && !listening && !voice.on && !rtAudio.running && wakeProblem == nil
        if !want { if voice.waking && !voice.on { voice.stopWake(); sayWake() }; return }
        guard !voice.waking, !wakeStarting else { return }
        wakeStarting = true
        voice.startWake { [weak self] problem in
            guard let self = self else { return }
            self.wakeStarting = false
            if let p = problem { self.wakeProblem = p; appLog("wake word could not start") }
            self.sayWake()
        }
    }
    func sayWake() { agent.send(["c": "wake-state", "on": voice.waking, "problem": wakeProblem ?? ""]) }

    // ---- voice: hold to talk, tap for a session, the Talk button
    func wireVoice() {
        // "I can't hear the microphone", "I hear sound but no words yet": said in the panel at once.
        voice.onHint = { [weak self] t in self?.agent.send(["c": "voice-hint", "text": t]) }
        speech.onHint = { [weak self] t in self?.agent.send(["c": "voice-hint", "text": t]) }
        voice.onPartial = { [weak self] t in
            self?.agent.send(["c": "partial", "text": t, "wake": self?.voice.waking ?? false])
        }
        voice.onUtterance = { [weak self] t in
            appLog("heard utterance chars=\(t.count)")
            self?.agent.send(["c": "ask", "text": t, "heard": true, "wake": self?.voice.waking ?? false])
        }
        voice.onCalled = { [weak self] in self?.agent.send(["c": "called"]) }
        voice.onBargeIn = { [weak self] in self?.agent.send(["c": "barge-in"]) }
        voice.onSpeaking = { [weak self] on in self?.agent.send(["c": "speaking", "on": on]); if !on { self?.syncWake() } }
    }

    /// Ask for the Microphone and Speech Recognition the first time, with macOS's own prompts.
    func ensureVoicePermissions(mic: Bool, _ done: @escaping (String?) -> Void) {
        let speechNext = {
            SFSpeechRecognizer.requestAuthorization { st in
                DispatchQueue.main.async {
                    appLog("speech recognition permission status=\(st.rawValue)")
                    done(st == .authorized ? nil : "Speech recognition is not allowed for Jarvis. Open System Settings, Privacy & Security, Speech Recognition, and turn on Jarvis.")
                }
            }
        }
        guard mic else { speechNext(); return }
        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized: speechNext()
        case .notDetermined:
            appLog("asking for the microphone")
            AVCaptureDevice.requestAccess(for: .audio) { ok in
                DispatchQueue.main.async {
                    appLog("microphone permission granted=\(ok)")
                    if ok { speechNext() } else { done("The microphone is not allowed for Jarvis. Open System Settings, Privacy & Security, Microphone, and turn on Jarvis.") }
                }
            }
        default: done("The microphone is not allowed for Jarvis. Open System Settings, Privacy & Security, Microphone, and turn on Jarvis.")
        }
    }

    func toggleSession(source: String) {
        if wantsTalk || voice.on || rtAudio.running { stopSession(source: source) } else { startSession(mic: true, source: source) }
    }

    func startSession(mic: Bool, source: String) {
        let engine = (status["voiceEngine"] as? String) ?? "mac"
        appLog("session start requested source=\(source) engine=\(engine) mic=\(mic)")
        if source != "setup" { agent.send(["c": "panel", "focus": false]) }
        if engine == "none" { agent.send(["c": "voice-error", "message": "Voice is off. Turn it on in Settings, or type below."]); return }
        if wantsTalk { return }
        wantsTalk = true
        // One microphone, one listener: the talk session takes over from waiting for the name.
        voice.stopWake()
        voiceGeneration += 1
        let generation = voiceGeneration
        if engine == "openai" || engine == "gemini" {
            ensureVoicePermissions(mic: true) { [weak self] problem in
                guard self?.voiceGeneration == generation else { return }
                if let problem = problem { self?.wantsTalk = false; appLog("listening error"); self?.agent.send(["c": "voice-error", "message": problem]); return }
                self?.agent.send(["c": "session", "on": true, "engine": engine])
            }
            return
        }
        ensureVoicePermissions(mic: mic) { [weak self] problem in
            guard let self = self, self.voiceGeneration == generation else { return }
            if let problem = problem { self.wantsTalk = false; appLog("listening error"); self.agent.send(["c": "voice-error", "message": problem]); return }
            self.voice.start(mic: mic) { err in
                guard generation == self.voiceGeneration else { return }
                if let err = err { self.wantsTalk = false; appLog("listening error"); self.agent.send(["c": "voice-error", "message": err]); return }
                appLog("listening start (session, \(mic ? "microphone" : "recordings only"))")
                self.agent.send(["c": "session", "on": true, "engine": "mac"])
                self.updateIsland()
            }
        }
    }

    func stopSession(source: String) {
        wantsTalk = false
        voiceGeneration += 1
        if voice.on { voice.stop() }
        if rtAudio.running { rtAudio.stop(); agent.send(["c": "rt-stop"]) }
        agent.send(["c": "session", "on": false])
        appLog("listening stop (session) source=\(source)")
        updateIsland()
        syncWake()
    }

    // ---- checks only: evaluate a page, report the windows
    func evaluate(_ m: [String: Any]) {
        let id = m["id"] ?? ""
        let target = (m["target"] as? String) ?? "panel"
        let web: WKWebView? = target == "setup" ? setupWindow?.web : jarvisPanel?.web
        guard checksMode, let w = web, let js = m["js"] as? String else { agent.send(["c": "eval-result", "id": id, "error": "no such window"]); return }
        w.evaluateJavaScript(js) { [weak self] r, e in
            var out: Any = NSNull()
            if let r = r { out = JSONSerialization.isValidJSONObject([r]) ? r : String(describing: r) }
            self?.agent.send(["c": "eval-result", "id": id, "result": out, "error": e?.localizedDescription ?? NSNull()])
        }
    }

    func reportState(_ m: [String: Any]) {
        let (visible, why) = iconVisibility()
        let f = island?.frame ?? .zero
        let screenH = NSScreen.screens.first?.frame.height ?? 0
        agent.send(["c": "state-result", "id": m["id"] ?? "",
                    "iconVisible": visible, "iconWhy": why,
                    "indicatorShown": island?.window.isVisible ?? false,
                    // In screen-capture coordinates (top-left origin), points.
                    "indicator": ["x": f.midX, "y": screenH - f.midY, "w": f.width, "h": f.height],
                    // The panel's page area, top-left origin, points (checks click into it as a person would).
                    "panelFrame": { () -> [String: CGFloat] in
                        guard let p = jarvisPanel else { return [:] }
                        let c = p.panel.convertToScreen(p.web.frame)
                        return ["x": c.minX, "y": screenH - c.maxY, "w": c.width, "h": c.height]
                    }(),
                    "panelVisible": jarvisPanel?.panel.isVisible ?? false, "panelKey": jarvisPanel?.panel.isKeyWindow ?? false,
                    "panelOnScreen": jarvisPanel?.panel.isOnActiveSpace ?? false, "panelLoaded": jarvisPanel?.loaded ?? false,
                    "setupVisible": setupWindow?.window.isVisible ?? false,
                    "session": voice.on, "wake": voice.waking, "island": island?.view.state.kind ?? "", "speaking": voice.speaking, "listening": listening,
                    // Every visible titled Jarvis window (the indicator and the menu bar icon are not windows a person reads).
                    "windows": NSApp.windows.filter { $0.isVisible && $0.styleMask.contains(.titled) }.map { $0.title }])
    }

    /// Start again, so macOS applies a permission just switched on. Setup comes back at the same step.
    func restartApp() {
        appLog("restart requested")
        let path = Bundle.main.bundleURL.path
        let task = Process()
        task.executableURL = URL(fileURLWithPath: "/bin/sh")
        // Wait for this copy to quit, then open it again.
        task.arguments = ["-c", "sleep 1; /usr/bin/open -n \"$0\"", path]
        try? task.run()
        agent.send(["c": "quit"])
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { NSApp.terminate(nil) }
    }

    /// "Ask Jarvis" opens the panel with its box ready to type: the one time it takes the keyboard by itself.
    @objc func askJarvis() { agent.send(["c": "panel", "focus": true]) }

    func askQuestion(_ m: [String: Any]) {
        NSApp.activate(ignoringOtherApps: true)
        let a = NSAlert()
        a.messageText = "Jarvis asks"
        a.informativeText = (m["text"] as? String) ?? ""
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 360, height: 24))
        a.accessoryView = field
        a.addButton(withTitle: "Answer")
        a.addButton(withTitle: "Stop the task")
        a.window.initialFirstResponder = field
        let ok = a.runModal() == .alertFirstButtonReturn && !field.stringValue.isEmpty
        agent.send(["c": "answer", "id": m["id"] ?? "", "text": ok ? field.stringValue : NSNull()])
    }

    func showConfirm(_ m: [String: Any]) {
        guard let id = m["id"] as? String, let html = m["html"] as? String else { return }
        let p = WebPanel(html: html, width: 480, height: 360, title: "Jarvis", floating: true)
        panels[id] = p
        var answered = false
        let answer: (Bool) -> Void = { [weak self] ok in
            if answered { return }
            answered = true
            self?.agent.send(["c": "confirm", "id": id, "ok": ok])
            self?.panels[id]?.close()
            self?.panels[id] = nil
        }
        p.onMessage = { msg in answer(msg == "allow") }
        p.onClose = { answer(false) }
        p.show()
    }

    // Push to talk: Control-Option-Space held down records, letting go sends.
    func registerHotkey() {
        var spec = [EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed)),
                    EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyReleased))]
        InstallEventHandler(GetApplicationEventTarget(), { _, event, _ in
            // The key's own time, not when the handler ran: opening the panel on the press must not turn a tap into a hold.
            let at = GetEventTime(event)
            if GetEventKind(event) == UInt32(kEventHotKeyPressed) { DispatchQueue.main.async { hotkeyPressed?(at) } }
            else { DispatchQueue.main.async { hotkeyReleased?(at) } }
            return noErr
        }, 2, &spec, nil, nil)
        var ref: EventHotKeyRef?
        // A Carbon hotkey needs no Accessibility permission.
        let status = RegisterEventHotKey(UInt32(kVK_Space), UInt32(controlKey | optionKey), EventHotKeyID(signature: OSType(0x4A525653), id: 1), GetApplicationEventTarget(), 0, &ref)
        appLog("hotkey control-option-space registered=\(status == noErr) status=\(status)")
        hotkeyPressed = { [weak self] at in
            guard let self = self, self.hotkeyDownAt == nil else { return }
            self.hotkeyDownAt = at
            appLog("hotkey down")
            // Nothing heavy on the press, so the release is seen on time. Still down after 0.3 s: a hold, push to talk.
            // During a session the microphone is already listening; the release decides (a tap ends the session).
            self.holdTimer?.invalidate()
            self.holdTimer = Timer.scheduledTimer(withTimeInterval: 0.3, repeats: false) { [weak self] _ in
                guard let self = self, self.hotkeyDownAt != nil, !(self.voice.on || self.rtAudio.running) else { return }
                self.holding = true
                self.startListening()
            }
        }
        hotkeyReleased = { [weak self] at in
            guard let self = self, let t = self.hotkeyDownAt else { return }
            self.hotkeyDownAt = nil
            let held = max(0, at - t)
            self.holdTimer?.invalidate(); self.holdTimer = nil
            appLog("hotkey up held_ms=\(Int(held * 1000)) hold=\(self.holding)")
            if self.holding {
                self.holding = false
                self.stopListening()
            } else if held < 0.6 {
                // A tap: start or stop a voice session.
                self.toggleSession(source: "hotkey tap")
            }
        }
    }

    func startListening() {
        guard !listening else { return }
        let engine = (status["speech"] as? String) ?? "none"
        // No voice: the panel opens with its box ready to type.
        if engine == "none" { agent.send(["c": "panel", "focus": true]); return }
        listening = true
        voice.stopWake()
        setIcon("listening")
        agent.send(["c": "listening", "on": true])
        if engine == "macos" {
            speechStopRequested = false
            speech.onPartial = { [weak self] text in self?.agent.send(["c": "partial", "text": text]) }
            ensureVoicePermissions(mic: true) { [weak self] problem in
                guard let self = self else { return }
                if let problem = problem {
                    self.listening = false; self.setIcon(self.shownStateFromStatus())
                    appLog("listening error (permission)")
                    self.agent.send(["c": "voice-error", "message": problem])
                    return
                }
                self.speech.start { problem in
                    if let problem = problem {
                        self.listening = false; self.setIcon(self.shownStateFromStatus())
                        appLog("listening error")
                        self.agent.send(["c": "voice-error", "message": problem])
                    } else {
                        appLog("listening start (hold)")
                        if self.speechStopRequested { self.stopListening() }
                    }
                }
            }
            return
        }
        // A speech service chosen in settings: record, then the agent sends the recording there.
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("jarvis-voice-\(UUID().uuidString)")
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let r = VoiceRecorder(url: dir.appendingPathComponent("voice.wav"))
        guard r.start() else {
            listening = false
            agent.send(["c": "voice-error", "message": "The microphone could not be opened. Allow Jarvis in System Settings, Privacy & Security, Microphone, or type below."])
            return
        }
        recorder = r; voiceDir = dir
    }

    func stopListening() {
        guard listening else { return }
        defer { DispatchQueue.main.asyncAfter(deadline: .now() + 0.9) { [weak self] in self?.syncWake() } }
        if let r = recorder {
            r.stop(); listening = false; recorder = nil
            agent.send(["c": "voice", "path": r.url.path])
            return
        }
        if !speech.running { speechStopRequested = true; return }
        speech.stop { [weak self] text in
            guard let self = self else { return }
            appLog("listening stop (hold) heard_chars=\(text.count)")
            self.listening = false
            self.setIcon(self.shownStateFromStatus())
            let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
            if t.isEmpty { self.agent.send(["c": "heard-nothing"]) }
            else { self.agent.send(["c": "ask", "text": t, "heard": true]) }
        }
    }

    /// The hold that began is dropped: nothing heard is sent.
    func cancelListening() {
        if let r = recorder { r.stop(); recorder = nil }
        if speech.running { speech.stop { _ in } }
        speechStopRequested = true
        listening = false
        agent.send(["c": "listening", "on": false])
        appLog("listening cancelled (tap)")
    }

    func shownStateFromStatus() -> String { (status["state"] as? String) ?? "idle" }

    func alert(_ title: String, _ text: String) {
        NSApp.activate(ignoringOtherApps: true)
        let a = NSAlert(); a.messageText = title; a.informativeText = text; a.runModal()
    }
}
