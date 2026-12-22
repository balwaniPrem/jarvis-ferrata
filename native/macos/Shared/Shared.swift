// Shared by the helper (jarvis-helper) and the menu bar app (Jarvis). AppKit and WebKit only.
import AppKit
import AVFoundation
import WebKit

/// Every event Jarvis posts carries this in its source user data ("JARV"), so the input watcher can tell the person's
/// own keyboard and mouse from Jarvis's, and Jarvis's windows can refuse a click Jarvis itself posted.
let jarvisEventMarker: Int64 = 0x4A41_5256

/// A panel that drops any event Jarvis posted. A confirm window must only ever be answered by the person.
final class PersonOnlyPanel: NSPanel {
    /// The activity panel sits over the person's work: it takes the keyboard only while they are typing in one of its boxes.
    var keyboard = true
    override var canBecomeKey: Bool { keyboard }
    override func sendEvent(_ event: NSEvent) {
        if let cg = event.cgEvent, cg.getIntegerValueField(.eventSourceUserData) == jarvisEventMarker { return }
        // A click on Jarvis's window makes it key, so what the person types next lands in Jarvis's box, not in the app
        // behind it. A floating Jarvis panel takes the keyboard without activating Jarvis (like Spotlight): the person's
        // app stays in front, and no Space switches, full-screen apps included. Other windows activate Jarvis.
        if event.type == .leftMouseDown || event.type == .rightMouseDown {
            appLog("window click active=\(NSApp.isActive) key=\(isKeyWindow)")
            if !styleMask.contains(.nonactivatingPanel) && !NSApp.isActive { NSApp.activate(ignoringOtherApps: true) }
            if !isKeyWindow && keyboard { makeKey() }
        }
        super.sendEvent(event)
    }
}

/// A page whose buttons work on the first click, without its window taking the keyboard.
final class QuietWebView: WKWebView {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

/// The strip along the top of the activity panel that drags it.
final class DragStrip: NSView {
    var onMoved: (() -> Void)?
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) { window?.performDrag(with: event); onMoved?() }
    override func resetCursorRects() { addCursorRect(bounds, cursor: .openHand) }
}

/// A small window that shows an HTML page Jarvis wrote and reports the button the person pressed. The page posts
/// `window.webkit.messageHandlers.jarvis.postMessage(<string>)`.
final class WebPanel: NSObject, WKScriptMessageHandler, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate {
    let panel: PersonOnlyPanel
    let web: WKWebView
    var onMessage: ((String) -> Void)?
    var onClose: (() -> Void)?
    /// Set when the page has loaded and drawn; a panel that never gets there shows a native fallback instead.
    private(set) var loaded = false
    /// For the log: which window this is ("panel", "confirm").
    var name = "window"
    /** The page counts as loaded only if it has this element (the panel's mode chip): a wrong page is not "loaded". */
    var mustHaveId: String?
    private(set) var address: URL?
    private var retries = 0
    private var fallback: NSTextField?

    /// `html` is a page, or the address of a page Jarvis serves on 127.0.0.1.
    /// `quiet` is the activity panel: no title bar, rounded, dragged by its top, and never key unless asked to be.
    let strip = DragStrip()
    init(html: String, width: CGFloat, height: CGFloat, title: String, floating: Bool, quiet: Bool = false) {
        let config = WKWebViewConfiguration()
        let controller = WKUserContentController()
        config.userContentController = controller
        let frame = NSRect(x: 0, y: 0, width: width, height: height)
        web = quiet ? QuietWebView(frame: frame, configuration: config) : WKWebView(frame: frame, configuration: config)
        panel = PersonOnlyPanel(contentRect: NSRect(x: 0, y: 0, width: width, height: height),
                                styleMask: quiet ? [.borderless, .nonactivatingPanel] : floating ? [.titled, .closable, .nonactivatingPanel] : [.titled, .closable], backing: .buffered, defer: false)
        super.init()
        controller.add(self, name: "jarvis")
        panel.title = title
        if quiet {
            let box = NSView(frame: frame)
            box.wantsLayer = true
            box.layer?.cornerRadius = 18
            box.layer?.masksToBounds = true
            box.addSubview(web)
            strip.frame = NSRect(x: 0, y: height - 40, width: width - 170, height: 40)
            strip.autoresizingMask = [.minYMargin]
            box.addSubview(strip)
            panel.contentView = box
            panel.isOpaque = false
            panel.backgroundColor = .clear
            panel.hasShadow = true
            panel.keyboard = false
            panel.hidesOnDeactivate = false
        } else { panel.contentView = web }
        panel.isReleasedWhenClosed = false
        panel.delegate = self
        if floating { panel.level = .floating }
        // Shown on whatever Space the person is on, a full-screen app's included: never behind them on another Space.
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        panel.center()
        web.navigationDelegate = self
        web.uiDelegate = self
        web.autoresizingMask = [.width, .height]
        if html.hasPrefix("http://127.0.0.1:"), let u = URL(string: html) { address = u; web.load(URLRequest(url: u)) }
        else { web.loadHTMLString(html, baseURL: nil) }
    }

    // ---- loading, failure and recovery, logged without any page content
    func webView(_ w: WKWebView, didStartProvisionalNavigation n: WKNavigation!) { appLog("\(name) load started") }
    func webView(_ w: WKWebView, didFinish n: WKNavigation!) {
        // What drew, in numbers and fixed words only: never the text itself.
        let need = mustHaveId ?? ""
        let probe = "JSON.stringify({chars: document.body ? document.body.innerText.length : -1, jarvis: !!document.body && document.body.innerText.indexOf('Jarvis') >= 0, mode: (document.getElementById('modeChip')||{}).textContent || null, has: '\(need)' === '' || !!document.getElementById('\(need)'), width: window.innerWidth, height: window.innerHeight})"
        w.evaluateJavaScript(probe) { [weak self] result, error in
            guard let self = self else { return }
            let text = (result as? String) ?? "error=\(error?.localizedDescription ?? "none")"
            appLog("\(self.name) loaded \(text) frame=\(Int(w.frame.width))x\(Int(w.frame.height)) window=\(Int(self.panel.frame.width))x\(Int(self.panel.frame.height))@\(Int(self.panel.frame.minX)),\(Int(self.panel.frame.minY))")
            if let r = result as? String, r.contains("\"has\":true"), !r.contains("\"chars\":0,") && !r.contains("\"chars\":-1") {
                self.loaded = true
                self.fallback?.removeFromSuperview(); self.fallback = nil
            } else {
                // A wrong or empty page (for example another copy's address): load it again rather than show white.
                self.loaded = false
                self.retry()
            }
            if ProcessInfo.processInfo.environment["JARVIS_EVIDENCE"] == "1" {
                w.evaluateJavaScript("document.body ? document.body.innerText.slice(0, 400) : ''") { t, _ in
                    appLog("\(self.name) innerText (checks only): \(((t as? String) ?? "").replacingOccurrences(of: "\n", with: " | "))")
                }
            }
        }
    }
    func webView(_ w: WKWebView, didFail n: WKNavigation!, withError e: Error) { failed("load failed", e) }
    func webView(_ w: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) { failed("load failed before it began", e) }
    func webViewWebContentProcessDidTerminate(_ w: WKWebView) {
        appLog("\(name) web content process ended; reloading")
        retry()
    }
    private func failed(_ what: String, _ e: Error) {
        let ns = e as NSError
        appLog("\(name) \(what) domain=\(ns.domain) code=\(ns.code)")
        retry()
    }
    /// Load a different address (the agent's current one) in the same window.
    func reload(_ url: URL) { address = url; retries = 0; loaded = false; web.load(URLRequest(url: url)) }

    private func retry() {
        guard let u = address, retries < 8 else { return }
        retries += 1
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6 * Double(retries)) { [weak self] in self?.web.load(URLRequest(url: u)) }
    }

    /// A plain native line over the page, so the window is never blank while the page cannot be shown.
    func showFallback(_ text: String) {
        if loaded { return }
        let f = fallback ?? {
            let l = NSTextField(wrappingLabelWithString: "")
            l.font = NSFont.systemFont(ofSize: 15)
            l.textColor = NSColor(calibratedWhite: 0.067, alpha: 1)
            l.frame = NSRect(x: 20, y: 20, width: web.frame.width - 40, height: web.frame.height - 40)
            l.autoresizingMask = [.width, .height]
            panel.contentView?.addSubview(l)
            fallback = l
            return l
        }()
        f.stringValue = text
        appLog("\(name) fallback shown")
    }

    /// Only Jarvis's own pages load here; System Settings panes and outside links open where they belong.
    func webView(_ w: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if let u = action.request.url, !(u.scheme == "about" || u.scheme == "data" || (u.scheme == "http" && u.host == "127.0.0.1")) {
            NSWorkspace.shared.open(u); decisionHandler(.cancel); return
        }
        decisionHandler(.allow)
    }
    func webView(_ w: WKWebView, createWebViewWith c: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures f: WKWindowFeatures) -> WKWebView? {
        if let u = action.request.url { NSWorkspace.shared.open(u) }
        return nil
    }

    func show() {
        // A floating panel comes forward on the person's current Space and takes the keyboard without activating Jarvis.
        if !panel.styleMask.contains(.nonactivatingPanel) { NSApp.activate(ignoringOtherApps: true) }
        panel.orderFrontRegardless()
        panel.makeKey()
    }

    func close() { panel.orderOut(nil); panel.close() }

    /// The person clicked into one of the panel's boxes: it takes the keyboard, without Jarvis coming forward.
    func takeKeyboard() { panel.keyboard = true; panel.makeKey(); panel.makeFirstResponder(web) }
    /// The person asked to type: the keyboard, with the cursor in the box that is waiting.
    func readyToType() {
        takeKeyboard()
        let js = "(function(){var q=document.getElementById('q'),i=document.getElementById(q&&!q.hidden?'qInput':'ask');if(i)i.focus()})()"
        for wait in [0.05, 0.6] { DispatchQueue.main.asyncAfter(deadline: .now() + wait) { [weak self] in guard let self = self, self.panel.isKeyWindow else { return }; self.web.evaluateJavaScript(js, completionHandler: nil) } }
    }
    /// Done typing: the keyboard goes back to the application the person was in.
    func giveKeyboardBack() {
        panel.keyboard = false
        guard panel.isKeyWindow else { return }
        // Only leaving the screen makes a panel stop being key while another application is in front.
        panel.orderOut(nil); panel.orderFrontRegardless()
    }

    func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) {
        if let s = message.body as? String { onMessage?(s) }
    }

    func windowWillClose(_ notification: Notification) { onClose?() }
    /// The person clicked back into their own application: the panel is quiet again until they click into a box.
    func windowDidResignKey(_ notification: Notification) { if panel.styleMask.contains(.nonactivatingPanel) && !panel.styleMask.contains(.titled) { panel.keyboard = false } }
}

/// Records the microphone to a 16 kHz mono WAV file, for push to talk.
final class VoiceRecorder {
    private var recorder: AVAudioRecorder?
    let url: URL

    init(url: URL) { self.url = url }

    func start() -> Bool {
        let settings: [String: Any] = [
            AVFormatIDKey: Int(kAudioFormatLinearPCM), AVSampleRateKey: 16000, AVNumberOfChannelsKey: 1,
            AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false,
        ]
        guard let r = try? AVAudioRecorder(url: url, settings: settings) else { return false }
        recorder = r
        return r.record()
    }

    func stop() { recorder?.stop(); recorder = nil }
}

func jsonLine(_ obj: Any) -> String {
    guard let data = try? JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys]),
          let s = String(data: data, encoding: .utf8) else { return "{}" }
    return s
}

// ------------------------------------------------------------------ the Jarvis icon: the viewfinder

/// The Jarvis seal, the viewfinder, on a 14 x 14 grid: four corner brackets and a center square, stroke 1.6, butt
/// caps, miter joins. `step` moves the corners toward the center (the working animation), in grid units.
enum SealCenter { case empty, outlined, filled }

func drawSeal(origin: NSPoint, scale: CGFloat, color: NSColor, stroke: CGFloat = 1.6, center: SealCenter, step: CGFloat = 0, skipTopRight: Bool = false) {
    func p(_ x: CGFloat, _ y: CGFloat) -> NSPoint { NSPoint(x: origin.x + x * scale, y: origin.y + y * scale) }
    color.setStroke()
    color.setFill()
    let d = step
    let corners: [[(CGFloat, CGFloat)]] = [
        [(2 + d, 5 + d), (2 + d, 2 + d), (5 + d, 2 + d)],          // top left
        [(9 - d, 2 + d), (12 - d, 2 + d), (12 - d, 5 + d)],        // top right
        [(12 - d, 9 - d), (12 - d, 12 - d), (9 - d, 12 - d)],      // bottom right
        [(5 + d, 12 - d), (2 + d, 12 - d), (2 + d, 9 - d)],        // bottom left
    ]
    for (i, c) in corners.enumerated() {
        if skipTopRight && i == 1 { continue }
        let path = NSBezierPath()
        path.lineWidth = stroke * scale
        path.lineCapStyle = .butt
        path.lineJoinStyle = .miter
        path.move(to: p(c[0].0, c[0].1))
        path.line(to: p(c[1].0, c[1].1))
        path.line(to: p(c[2].0, c[2].1))
        path.stroke()
    }
    let r = NSRect(x: origin.x + 5.6 * scale, y: origin.y + 5.6 * scale, width: 2.8 * scale, height: 2.8 * scale)
    switch center {
    case .empty: break
    case .outlined:
        let path = NSBezierPath(rect: r)
        path.lineWidth = stroke * scale
        path.lineJoinStyle = .miter
        path.stroke()
    case .filled:
        // The stroke's outer edge, filled, so it is the same size as the outlined square.
        NSBezierPath(rect: r.insetBy(dx: -stroke * scale / 2, dy: -stroke * scale / 2)).fill()
    }
}

/// The app icon on a 64 grid: an ink square, the Ferrata mark's cable and rungs in white, and the seal in ink on a
/// white tile fused into the lower right corner. Sharp corners. Drawn in a flipped (top-left origin) context.
func drawAppIcon(size: CGFloat) {
    let s = size / 64
    let ink = NSColor(calibratedRed: 17 / 255, green: 17 / 255, blue: 17 / 255, alpha: 1)
    ink.setFill()
    NSBezierPath(rect: NSRect(x: 0, y: 0, width: size, height: size)).fill()
    NSColor.white.setStroke()
    // The mark, translate(9,9) scale(1.1), stroke 2.6, square caps.
    func m(_ x: CGFloat, _ y: CGFloat) -> NSPoint { NSPoint(x: (9 + 1.1 * x) * s, y: (9 + 1.1 * y) * s) }
    for (a, b) in [((4.0, 27.0), (4.0, 5.0)), ((4.0, 23.0), (20.0, 23.0)), ((4.0, 16.0), (26.0, 16.0)), ((4.0, 9.0), (16.0, 9.0))] {
        let path = NSBezierPath()
        path.lineWidth = 2.6 * 1.1 * s
        path.lineCapStyle = .square
        path.move(to: m(CGFloat(a.0), CGFloat(a.1)))
        path.line(to: m(CGFloat(b.0), CGFloat(b.1)))
        path.stroke()
    }
    // The tile: white, with a 2px ink border.
    let tile = NSRect(x: 38 * s, y: 38 * s, width: 22 * s, height: 22 * s)
    NSColor.white.setFill()
    NSBezierPath(rect: tile).fill()
    ink.setStroke()
    let border = NSBezierPath(rect: tile)
    border.lineWidth = 2 * s
    border.lineJoinStyle = .miter
    border.stroke()
    // The seal, translate(41,41) scale(16/14).
    drawSeal(origin: NSPoint(x: 41 * s, y: 41 * s), scale: 16.0 / 14.0 * s, color: ink, center: .outlined)
}

func appIconImage(pixels: Int) -> NSBitmapImageRep {
    let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.saveGraphicsState()
    let ctx = NSGraphicsContext(bitmapImageRep: rep)!
    NSGraphicsContext.current = ctx
    // Flip, so the drawing reads top-left like the SVG.
    ctx.cgContext.translateBy(x: 0, y: CGFloat(pixels))
    ctx.cgContext.scaleBy(x: 1, y: -1)
    drawAppIcon(size: CGFloat(pixels))
    NSGraphicsContext.restoreGraphicsState()
    return rep
}

/// A line about what the menu bar app did, for checking it without a picture of the screen: states only, never what
/// anyone typed or saw. ~/Library/Logs/Jarvis/menu-bar.log, kept short.
func appLog(_ line: String) {
    let dir = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/Jarvis")
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let file = dir.appendingPathComponent("menu-bar.log")
    if let a = try? FileManager.default.attributesOfItem(atPath: file.path), let n = a[.size] as? Int, n > 200_000 { try? FileManager.default.removeItem(at: file) }
    let stamp = ISO8601DateFormatter().string(from: Date())
    let data = "\(stamp) \(line)\n".data(using: .utf8)!
    if let h = try? FileHandle(forWritingTo: file) { h.seekToEndOfFile(); h.write(data); try? h.close() }
    else { try? data.write(to: file) }
}
