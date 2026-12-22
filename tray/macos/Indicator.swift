// The top indicator: a small viewfinder near the top of the screen, for Macs whose menu bar hides Jarvis's icon behind
// the camera notch. It sits just left of the notch (or top center without one), always on top, shows the state
// (watching, listening, speaking, working, waiting) and opens the Jarvis panel when clicked. It is floating chrome, so
// it is a pill.
import AppKit

final class IndicatorView: NSView {
    var state = "watching" { didSet { needsDisplay = true } }
    var step: CGFloat = 0 { didSet { needsDisplay = true } }
    var onClick: (() -> Void)?

    override func draw(_ r: NSRect) {
        let ink = NSColor(calibratedRed: 17 / 255, green: 17 / 255, blue: 17 / 255, alpha: 1)
        let pill = NSBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5), xRadius: bounds.height / 2, yRadius: bounds.height / 2)
        NSColor.white.setFill(); pill.fill()
        NSColor(calibratedRed: 232 / 255, green: 230 / 255, blue: 225 / 255, alpha: 1).setStroke(); pill.lineWidth = 1; pill.stroke()
        guard let ctx = NSGraphicsContext.current?.cgContext else { return }
        ctx.saveGState()
        // The seal is drawn top-left down, like the SVG.
        let size: CGFloat = 16, scale = size / 14
        ctx.translateBy(x: (bounds.width - size) / 2, y: (bounds.height + size) / 2)
        ctx.scaleBy(x: 1, y: -1)
        switch state {
        case "idle": drawSeal(origin: .zero, scale: scale, color: ink.withAlphaComponent(0.5), stroke: 1.25, center: .empty)
        case "listening", "speaking": drawSeal(origin: .zero, scale: scale, color: ink, center: .filled)
        case "waiting": drawSeal(origin: .zero, scale: scale, color: ink, center: .filled, skipTopRight: true)
        case "working": drawSeal(origin: .zero, scale: scale, color: ink, center: .outlined, step: step)
        default: drawSeal(origin: .zero, scale: scale, color: ink, center: .outlined)
        }
        ctx.restoreGState()
    }

    override func mouseDown(with e: NSEvent) { appLog("indicator clicked"); onClick?() }
    override func acceptsFirstMouse(for e: NSEvent?) -> Bool { true }
}

final class Indicator {
    let window: NSPanel
    let view: IndicatorView
    private var timer: Timer?
    private var stepped = false

    init(onClick: @escaping () -> Void) {
        let w: CGFloat = 34, h: CGFloat = 22
        view = IndicatorView(frame: NSRect(x: 0, y: 0, width: w, height: h))
        view.onClick = onClick
        window = NSPanel(contentRect: NSRect(x: 0, y: 0, width: w, height: h), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        window.isOpaque = false
        window.backgroundColor = .clear
        window.hasShadow = false
        window.level = .popUpMenu
        window.collectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle, .fullScreenAuxiliary]
        window.contentView = view
        window.isReleasedWhenClosed = false
        place()
    }

    /// Just left of the notch, inside the menu bar strip; top center on a screen without one.
    func place() {
        guard let screen = NSScreen.screens.first(where: { $0.frame.origin == .zero }) ?? NSScreen.main else { return }
        let f = screen.frame, menuBar = max(f.maxY - screen.visibleFrame.maxY, 24)
        var x = f.midX - window.frame.width / 2
        if #available(macOS 12.0, *), let left = screen.auxiliaryTopLeftArea { x = left.maxX - window.frame.width - 10 }
        let y = f.maxY - menuBar + (menuBar - window.frame.height) / 2
        window.setFrameOrigin(NSPoint(x: x, y: y))
    }

    func show(_ on: Bool) {
        if on { place(); window.orderFrontRegardless() } else { window.orderOut(nil) }
    }

    func setState(_ s: String) {
        guard s != view.state || (s == "working") != (timer != nil) else { return }
        view.state = s
        timer?.invalidate(); timer = nil
        view.step = 0
        if s == "working" {
            if NSWorkspace.shared.accessibilityDisplayShouldReduceMotion { view.step = 1.2; return }
            timer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in
                guard let self = self else { return }
                self.stepped.toggle(); self.view.step = self.stepped ? 1.2 : 0
            }
        }
    }

    var frame: NSRect { window.frame }
}
