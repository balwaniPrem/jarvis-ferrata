// The island: a small black shape that grows out of the camera notch, and the same shape at the top center of a screen
// without one. It is the glance; the activity panel is the detail.
//
//   idle        a tiny dot beside the notch (filled while Jarvis listens for its name)
//   listening   a waveform of the microphone's real level
//   thinking    a soft pulse
//   working     one line saying what Jarvis is doing, with a tick for every step done
//   paused      two bars and "Paused"
//   needs you   the question, with Approve and Not now
//   done        a check, for a moment
//
// It never takes the keyboard or the front, and drops any click Jarvis itself posted. Its window is exactly the size of
// the shape, so everything around it stays the person's.
import AppKit

struct IslandState: Equatable {
    var kind = "idle"
    /// Listening for its name.
    var ear = false
    var line = ""
    var steps = 0
    var title = ""
    var approve = "Approve"
    var deny = "Not now"
    var confirmId = ""

    init(_ m: [String: Any] = [:]) {
        kind = (m["kind"] as? String) ?? "idle"
        ear = (m["ear"] as? Bool) ?? false
        line = (m["line"] as? String) ?? ""
        steps = (m["steps"] as? Int) ?? 0
        title = (m["title"] as? String) ?? ""
        approve = (m["approve"] as? String) ?? "Approve"
        deny = (m["deny"] as? String) ?? "Not now"
        confirmId = (m["confirmId"] as? String) ?? ""
    }
}

/// Where the notch is on a screen: its width (0 without one) and the height of the menu bar strip.
struct NotchShape { var width: CGFloat; var height: CGFloat }

func notch(of screen: NSScreen) -> NotchShape {
    let strip = max(screen.frame.maxY - screen.visibleFrame.maxY, 24)
    if #available(macOS 12.0, *), let l = screen.auxiliaryTopLeftArea, let r = screen.auxiliaryTopRightArea, r.minX > l.maxX { return NotchShape(width: r.minX - l.maxX, height: max(l.height, 24)) }
    return NotchShape(width: 0, height: strip)
}

final class IslandView: NSView {
    var state = IslandState() { didSet { needsDisplay = true } }
    var shape = NotchShape(width: 0, height: 24) { didSet { needsDisplay = true } }
    /// The microphone's level now, 0 to 1, and the last few, newest last.
    var levels: [CGFloat] = Array(repeating: 0, count: 7) { didSet { needsDisplay = true } }
    /// 0 to 1, for the pulse.
    var beat: CGFloat = 1 { didSet { needsDisplay = true } }
    var onOpen: (() -> Void)?
    var onAnswer: ((String, Bool) -> Void)?

    static let paper = NSColor(calibratedRed: 247 / 255, green: 246 / 255, blue: 243 / 255, alpha: 1)
    static let dim = NSColor(calibratedRed: 138 / 255, green: 134 / 255, blue: 126 / 255, alpha: 1)
    static let field = NSColor.black
    static let lineFont = NSFont.systemFont(ofSize: 12, weight: .medium)
    static let titleFont = NSFont.systemFont(ofSize: 13, weight: .semibold)

    override var isFlipped: Bool { true }

    /// How big the shape is for a state. Beside the notch it needs a wing on each side, equal so it stays centered.
    static func size(_ s: IslandState, _ n: NotchShape) -> NSSize {
        let wing: CGFloat = 34
        func text(_ t: String, _ f: NSFont) -> CGFloat { ceil((t as NSString).size(withAttributes: [.font: f]).width) }
        switch s.kind {
        case "listening", "thinking", "done", "paused", "speaking":
            return NSSize(width: n.width > 0 ? n.width + wing * 2 : 84, height: n.width > 0 ? n.height : 26)
        case "working":
            let line = min(300, text(s.line, lineFont)) + 74
            return n.width > 0 ? NSSize(width: max(n.width + wing * 2, line), height: n.height + 24) : NSSize(width: max(140, line), height: 28)
        case "needs":
            return NSSize(width: max(n.width + wing * 2, 380), height: (n.width > 0 ? n.height : 10) + 82)
        default:
            return n.width > 0 ? NSSize(width: n.width + 36, height: n.height) : NSSize(width: 22, height: 12)
        }
    }

    /// Where the words go: under the notch, or the whole shape without one.
    private var body: NSRect { shape.width > 0 ? NSRect(x: 0, y: shape.height, width: bounds.width, height: bounds.height - shape.height) : bounds }
    private var approveRect: NSRect { NSRect(x: bounds.width / 2 + 5, y: bounds.height - 38, width: 124, height: 27) }
    private var denyRect: NSRect { NSRect(x: bounds.width / 2 - 129, y: bounds.height - 38, width: 124, height: 27) }

    override func draw(_ dirty: NSRect) {
        // Square to the top edge of the screen, round at the bottom, like the notch it grows from.
        let r = min(state.kind == "needs" ? 18 : 11, bounds.height / 2)
        let p = NSBezierPath()
        p.move(to: NSPoint(x: 0, y: 0)); p.line(to: NSPoint(x: bounds.maxX, y: 0))
        p.line(to: NSPoint(x: bounds.maxX, y: bounds.maxY - r))
        p.appendArc(withCenter: NSPoint(x: bounds.maxX - r, y: bounds.maxY - r), radius: r, startAngle: 0, endAngle: 90)
        p.line(to: NSPoint(x: r, y: bounds.maxY))
        p.appendArc(withCenter: NSPoint(x: r, y: bounds.maxY - r), radius: r, startAngle: 90, endAngle: 180)
        p.close()
        IslandView.field.setFill(); p.fill()

        let wing: CGFloat = 17, mid = shape.width > 0 ? shape.height / 2 : bounds.midY
        switch state.kind {
        case "listening":
            wave(NSPoint(x: shape.width > 0 ? wing : bounds.midX, y: mid))
        case "speaking":
            wave(NSPoint(x: shape.width > 0 ? wing : bounds.midX, y: mid), fixed: [0.3, 0.6, 0.9, 0.6, 0.3])
        case "thinking":
            dot(NSPoint(x: shape.width > 0 ? wing : bounds.midX, y: mid), 3.5 + beat, IslandView.paper.withAlphaComponent(0.45 + 0.55 * beat))
        case "done":
            check(NSPoint(x: shape.width > 0 ? wing : bounds.midX, y: mid))
        case "paused":
            bars(NSPoint(x: shape.width > 0 ? wing : bounds.midX, y: mid))
        case "working":
            let b = body, cy = b.midY - (shape.width > 0 ? 2 : 0)
            dot(NSPoint(x: 20, y: cy), 3, IslandView.paper.withAlphaComponent(0.45 + 0.55 * beat))
            text(state.line, IslandView.lineFont, IslandView.paper, NSRect(x: 32, y: cy - 8, width: b.width - 74, height: 17), .left)
            // The tick: how many steps are done.
            if state.steps > 0 {
                let label = "\(state.steps)"
                check(NSPoint(x: b.width - 27, y: cy), 3.4)
                text(label, NSFont.monospacedDigitSystemFont(ofSize: 11, weight: .medium), IslandView.dim, NSRect(x: b.width - 21, y: cy - 7.5, width: 18, height: 15), .left)
            }
        case "needs":
            let b = body
            text(state.title, IslandView.titleFont, IslandView.paper, NSRect(x: 18, y: b.minY + 3, width: b.width - 36, height: 18), .center)
            text(state.line, IslandView.lineFont, IslandView.dim, NSRect(x: 18, y: b.minY + 21, width: b.width - 36, height: 16), .center)
            if state.confirmId.isEmpty { text("Answer in the panel", IslandView.lineFont, IslandView.paper, NSRect(x: 18, y: b.maxY - 32, width: b.width - 36, height: 16), .center) }
            else {
                button(denyRect, state.deny, filled: false)
                button(approveRect, state.approve, filled: true)
            }
        default:
            let at = shape.width > 0 ? NSPoint(x: bounds.maxX - 9, y: mid) : NSPoint(x: bounds.midX, y: 6)
            dot(at, 2, state.ear ? IslandView.paper : IslandView.dim.withAlphaComponent(0.7))
        }
    }

    private func dot(_ c: NSPoint, _ r: CGFloat, _ color: NSColor) { color.setFill(); NSBezierPath(ovalIn: NSRect(x: c.x - r, y: c.y - r, width: r * 2, height: r * 2)).fill() }
    private func wave(_ c: NSPoint, fixed: [CGFloat]? = nil) {
        let hs = fixed ?? Array(levels.suffix(5))
        IslandView.paper.setFill()
        for (i, l) in hs.enumerated() {
            let h = 3 + 11 * min(1, max(0, l)), x = c.x + (CGFloat(i) - CGFloat(hs.count - 1) / 2) * 4.4
            NSBezierPath(roundedRect: NSRect(x: x - 1.2, y: c.y - h / 2, width: 2.4, height: h), xRadius: 1.2, yRadius: 1.2).fill()
        }
    }
    private func bars(_ c: NSPoint) { IslandView.paper.setFill(); for dx in [-3.2, 1.2] { NSBezierPath(rect: NSRect(x: c.x + dx, y: c.y - 4.5, width: 2.2, height: 9)).fill() } }
    private func check(_ c: NSPoint, _ s: CGFloat = 5) {
        let p = NSBezierPath(); p.lineWidth = max(1.5, s * 0.36); p.lineCapStyle = .square; p.lineJoinStyle = .miter
        p.move(to: NSPoint(x: c.x - s, y: c.y + s * 0.1)); p.line(to: NSPoint(x: c.x - s * 0.25, y: c.y + s * 0.75)); p.line(to: NSPoint(x: c.x + s, y: c.y - s * 0.7))
        IslandView.paper.setStroke(); p.stroke()
    }
    private func text(_ t: String, _ f: NSFont, _ c: NSColor, _ r: NSRect, _ a: NSTextAlignment) {
        let st = NSMutableParagraphStyle(); st.alignment = a; st.lineBreakMode = .byTruncatingTail
        (t as NSString).draw(with: r, options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine], attributes: [.font: f, .foregroundColor: c, .paragraphStyle: st])
    }
    private func button(_ r: NSRect, _ t: String, filled: Bool) {
        let p = NSBezierPath(roundedRect: r, xRadius: r.height / 2, yRadius: r.height / 2)
        (filled ? IslandView.paper : NSColor(calibratedWhite: 0.17, alpha: 1)).setFill(); p.fill()
        text(t, IslandView.lineFont, filled ? .black : IslandView.paper, NSRect(x: r.minX + 6, y: r.midY - 8, width: r.width - 12, height: 17), .center)
    }

    override func mouseUp(with e: NSEvent) {
        let p = convert(e.locationInWindow, from: nil)
        if state.kind == "needs", !state.confirmId.isEmpty {
            if approveRect.contains(p) { onAnswer?(state.confirmId, true); return }
            if denyRect.contains(p) { onAnswer?(state.confirmId, false); return }
        }
        onOpen?()
    }
    override func mouseDown(with e: NSEvent) {}
    override func acceptsFirstMouse(for e: NSEvent?) -> Bool { true }

    // For VoiceOver: what the island says, and the two answers.
    override func isAccessibilityElement() -> Bool { true }
    override func accessibilityRole() -> NSAccessibility.Role? { .button }
    override func accessibilityLabel() -> String? {
        switch state.kind {
        case "needs": return "Jarvis needs you. \(state.title) \(state.line)"
        case "working": return "Jarvis is working. \(state.line)"
        default: return "Jarvis, \(state.kind)"
        }
    }
    override func accessibilityPerformPress() -> Bool { onOpen?(); return true }
}

/// Never the key window, never the main one, and deaf to anything Jarvis posted.
final class IslandWindow: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
    override func sendEvent(_ event: NSEvent) {
        if let cg = event.cgEvent, cg.getIntegerValueField(.eventSourceUserData) == jarvisEventMarker { return }
        super.sendEvent(event)
    }
}

final class Island {
    let window: IslandWindow
    let view = IslandView(frame: NSRect(x: 0, y: 0, width: 22, height: 12))
    /// The microphone's level, asked for while listening.
    var level: (() -> Float)?
    private var timer: Timer?
    private var phase: Double = 0

    init(onOpen: @escaping () -> Void, onAnswer: @escaping (String, Bool) -> Void) {
        view.onOpen = onOpen
        view.onAnswer = onAnswer
        window = IslandWindow(contentRect: view.frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        window.isOpaque = false
        window.backgroundColor = .clear
        window.hasShadow = false
        window.level = .popUpMenu
        window.collectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle, .fullScreenAuxiliary]
        window.contentView = view
        window.isReleasedWhenClosed = false
        window.becomesKeyOnlyIfNeeded = true
        place()
    }

    /// The screen with the notch when there is one, else the one with the menu bar.
    static func screen() -> NSScreen? { NSScreen.screens.first { notch(of: $0).width > 0 } ?? NSScreen.screens.first { $0.frame.origin == .zero } ?? NSScreen.main }

    func place() {
        guard let screen = Island.screen() else { return }
        let n = notch(of: screen)
        view.shape = n
        let size = IslandView.size(view.state, n)
        // The notch is not always exactly in the middle of the screen: grow from its own center.
        var mid = screen.frame.midX
        if #available(macOS 12.0, *), n.width > 0, let l = screen.auxiliaryTopLeftArea { mid = l.maxX + n.width / 2 }
        let f = NSRect(x: (mid - size.width / 2).rounded(), y: screen.frame.maxY - size.height, width: size.width, height: size.height)
        guard f != window.frame else { return }
        window.setFrame(f, display: true)
        view.frame = NSRect(origin: .zero, size: size)
    }

    func show(_ on: Bool) { if on { place(); window.orderFrontRegardless() } else { window.orderOut(nil) } }

    func set(_ s: IslandState) {
        guard s != view.state else { return }
        view.state = s
        place()
        let moves = ["listening", "thinking", "working"].contains(s.kind)
        let still = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        if !moves || still {
            timer?.invalidate(); timer = nil; view.beat = 1
            if s.kind == "listening" { view.levels = [0, 0, 0.3, 0.6, 0.9, 0.6, 0.3] }
        } else if timer == nil {
            phase = 0
            let t = Timer(timeInterval: 1.0 / 15, repeats: true) { [weak self] _ in self?.tick() }
            RunLoop.main.add(t, forMode: .common)
            timer = t
        }
    }
    private func tick() {
        phase += 1.0 / 15
        if view.state.kind == "listening" { view.levels = Array(view.levels.dropFirst()) + [CGFloat(level?() ?? 0)] }
        else { view.beat = CGFloat(0.5 + 0.5 * cos(phase * 2 * .pi / 1.6)) }
    }

    var frame: NSRect { window.frame }

    /// For documentation and checks: every state drawn to a PNG, on a Mac with a notch and one without. Opens no window.
    static func render(to dir: URL) {
        var states: [(String, IslandState)] = []
        func add(_ name: String, _ m: [String: Any]) { states.append((name, IslandState(m))) }
        add("idle", ["kind": "idle"]); add("idle-ear", ["kind": "idle", "ear": true]); add("listening", ["kind": "listening"]); add("thinking", ["kind": "thinking"])
        add("working", ["kind": "working", "line": "Saving a draft in Mail to Ana", "steps": 2])
        add("paused", ["kind": "paused"]); add("done", ["kind": "done"])
        add("needs", ["kind": "needs", "title": "Send this?", "line": "Send an email to ana@example.com: \"Friday\"", "confirmId": "1", "approve": "Allow once"])
        add("needs-screen", ["kind": "needs", "title": "I need your screen for a few seconds", "line": "Click \"Canvas\" in Figma", "confirmId": "1", "approve": "Use it now"])
        add("question", ["kind": "needs", "title": "Jarvis asks", "line": "Which calendar should this go in?"])
        for (suffix, n) in [("notch", NotchShape(width: 185, height: 32)), ("plain", NotchShape(width: 0, height: 24))] {
            for (name, s) in states {
                let v = IslandView(frame: .zero), size = IslandView.size(s, n), pad: CGFloat = 24
                v.state = s; v.shape = n; v.levels = [0, 0, 0.35, 0.8, 1, 0.55, 0.25]
                v.frame = NSRect(origin: .zero, size: size)
                let W = Int(max(size.width, 200) + pad * 2), H = Int(size.height + pad)
                guard let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: W * 2, pixelsHigh: H * 2, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) else { continue }
                NSGraphicsContext.saveGraphicsState()
                let ctx = NSGraphicsContext(bitmapImageRep: rep)!
                // Flipped, like the view, so words are drawn the right way up.
                let cg = ctx.cgContext
                cg.translateBy(x: 0, y: CGFloat(H * 2)); cg.scaleBy(x: 2, y: -2)
                NSGraphicsContext.current = NSGraphicsContext(cgContext: cg, flipped: true)
                NSColor(calibratedRed: 0.72, green: 0.75, blue: 0.79, alpha: 1).setFill(); NSRect(x: 0, y: 0, width: W, height: H).fill()
                cg.translateBy(x: ((CGFloat(W) - size.width) / 2).rounded(), y: 0)
                v.draw(v.bounds)
                if n.width > 0 {
                    // Where the camera is, so nothing is drawn behind it by mistake.
                    NSColor(calibratedRed: 0.85, green: 0.3, blue: 0.2, alpha: 0.35).setStroke()
                    let c = NSBezierPath(rect: NSRect(x: (size.width - n.width) / 2, y: 0, width: n.width, height: n.height)); c.lineWidth = 0.5; c.stroke()
                }
                NSGraphicsContext.restoreGraphicsState()
                try? rep.representation(using: .png, properties: [:])?.write(to: dir.appendingPathComponent("island-\(suffix)-\(name).png"))
            }
        }
    }
}
