import AppKit
import Foundation

private let windowWidth: CGFloat = 420
private let windowHeight: CGFloat = 82
private let islandInset: CGFloat = 14
private let islandTop: CGFloat = 24
private let islandHeight: CGFloat = 52

private struct StatusPayload: Decodable {
    let visible: Bool?
    let tone: String?
    let label: String?
    let message: String?
    let detail: String?
}

private struct HelperCommand: Decodable {
    let command: String
    let payload: StatusPayload?
}

private final class NotchPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

private final class IslandView: NSView {
    var onOpen: (() -> Void)?
    private var payload = StatusPayload(visible: false, tone: nil, label: nil, message: nil, detail: nil)
    private var notchSize = CGSize(width: 184, height: 32)
    private var animationTimer: Timer?
    private var animationStartedAt = Date()

    override var isFlipped: Bool { true }

    func update(payload: StatusPayload, notchSize: CGSize) {
        self.payload = payload
        self.notchSize = notchSize
        updateAnimation()
        needsDisplay = true
    }

    override func draw(_ dirtyRect: NSRect) {
        super.draw(dirtyRect)
        guard payload.visible == true else { return }

        NSColor.black.setFill()
        connectorPath().fill()
        NSBezierPath(
            roundedRect: NSRect(
                x: islandInset,
                y: islandTop,
                width: bounds.width - islandInset * 2,
                height: islandHeight
            ),
            xRadius: islandHeight / 2,
            yRadius: islandHeight / 2
        ).fill()

        drawDot()
        drawText()
    }

    override func mouseDown(with event: NSEvent) {
        guard payload.visible == true else { return }
        onOpen?()
    }

    private func connectorPath() -> NSBezierPath {
        let width = min(max(notchSize.width, 160), 240)
        let left = (bounds.width - width) / 2
        let right = left + width
        let bottom = min(max(notchSize.height, islandTop + 4), islandTop + 14)
        let radius: CGFloat = 14
        let path = NSBezierPath()
        path.move(to: NSPoint(x: left, y: 0))
        path.line(to: NSPoint(x: right, y: 0))
        path.line(to: NSPoint(x: right, y: bottom - radius))
        path.curve(
            to: NSPoint(x: right - radius, y: bottom),
            controlPoint1: NSPoint(x: right, y: bottom - radius / 2),
            controlPoint2: NSPoint(x: right - radius / 2, y: bottom)
        )
        path.line(to: NSPoint(x: left + radius, y: bottom))
        path.curve(
            to: NSPoint(x: left, y: bottom - radius),
            controlPoint1: NSPoint(x: left + radius / 2, y: bottom),
            controlPoint2: NSPoint(x: left, y: bottom - radius / 2)
        )
        path.close()
        return path
    }

    private func drawDot() {
        let color: NSColor
        switch payload.tone {
        case "success": color = .systemGreen
        case "warning": color = .systemOrange
        case "error": color = .systemRed
        default: color = .systemBlue
        }

        var alpha: CGFloat = 1
        if payload.tone == "running" {
            let elapsed = Date().timeIntervalSince(animationStartedAt)
            alpha = CGFloat(0.65 + 0.35 * ((sin(elapsed * .pi * 1.4) + 1) / 2))
        }

        color.withAlphaComponent(alpha).setFill()
        NSBezierPath(ovalIn: NSRect(x: 30, y: 45.5, width: 9, height: 9)).fill()
    }

    private func drawText() {
        let paragraph = NSMutableParagraphStyle()
        paragraph.lineBreakMode = .byTruncatingTail
        paragraph.alignment = .left

        let labelAttributes: [NSAttributedString.Key: Any] = [
            .font: NSFont.systemFont(ofSize: 13, weight: .semibold),
            .foregroundColor: NSColor.white,
            .paragraphStyle: paragraph
        ]
        let messageAttributes: [NSAttributedString.Key: Any] = [
            .font: NSFont.systemFont(ofSize: 12.5),
            .foregroundColor: NSColor.white.withAlphaComponent(0.68),
            .paragraphStyle: paragraph
        ]

        let detailParagraph = paragraph.mutableCopy() as! NSMutableParagraphStyle
        detailParagraph.alignment = .right
        let detailAttributes: [NSAttributedString.Key: Any] = [
            .font: NSFont.systemFont(ofSize: 11.5),
            .foregroundColor: NSColor.white.withAlphaComponent(0.48),
            .paragraphStyle: detailParagraph
        ]

        NSString(string: payload.label ?? "执行中").draw(
            in: NSRect(x: 51, y: 41, width: 72, height: 20),
            withAttributes: labelAttributes
        )
        NSString(string: payload.message ?? "").draw(
            in: NSRect(x: 121, y: 41, width: 145, height: 20),
            withAttributes: messageAttributes
        )
        NSString(string: payload.detail ?? "").draw(
            in: NSRect(x: 260, y: 41.5, width: 126, height: 20),
            withAttributes: detailAttributes
        )
    }

    private func updateAnimation() {
        animationTimer?.invalidate()
        animationTimer = nil
        guard payload.visible == true, payload.tone == "running" else { return }
        animationStartedAt = Date()
        animationTimer = Timer.scheduledTimer(withTimeInterval: 1 / 30, repeats: true) { [weak self] _ in
            self?.needsDisplay = true
        }
    }
}

private final class NotchController {
    private let panel: NotchPanel
    private let islandView: IslandView
    private var payload = StatusPayload(visible: false, tone: nil, label: nil, message: nil, detail: nil)

    init() {
        panel = NotchPanel(
            contentRect: NSRect(x: 0, y: 0, width: windowWidth, height: windowHeight),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        islandView = IslandView(frame: NSRect(x: 0, y: 0, width: windowWidth, height: windowHeight))

        panel.contentView = islandView
        panel.isFloatingPanel = true
        panel.becomesKeyOnlyIfNeeded = true
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.isMovable = false
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.level = NSWindow.Level(rawValue: NSWindow.Level.mainMenu.rawValue + 3)
        panel.collectionBehavior = [.fullScreenAuxiliary, .stationary, .canJoinAllSpaces, .ignoresCycle]
        panel.ignoresMouseEvents = false

        islandView.onOpen = {
            FileHandle.standardOutput.write(Data("{\"event\":\"open\"}\n".utf8))
        }

        NotificationCenter.default.addObserver(
            self,
            selector: #selector(screenParametersChanged),
            name: NSApplication.didChangeScreenParametersNotification,
            object: nil
        )
        positionPanel()
    }

    func apply(_ payload: StatusPayload) {
        self.payload = payload
        positionPanel()
        islandView.update(payload: payload, notchSize: notchMetrics(for: targetScreen()))
        if payload.visible == true {
            panel.orderFrontRegardless()
        } else {
            panel.orderOut(nil)
        }
    }

    @objc private func screenParametersChanged() {
        positionPanel()
        islandView.update(payload: payload, notchSize: notchMetrics(for: targetScreen()))
    }

    private func positionPanel() {
        let frame = targetScreen().frame
        panel.setFrame(
            NSRect(
                x: frame.midX - windowWidth / 2,
                y: frame.maxY - windowHeight,
                width: windowWidth,
                height: windowHeight
            ),
            display: true
        )
    }

    private func targetScreen() -> NSScreen {
        NSScreen.screens.first(where: { screen in
            guard let displayID = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? CGDirectDisplayID else {
                return false
            }
            return CGDisplayIsBuiltin(displayID) != 0
        }) ?? NSScreen.main ?? NSScreen.screens[0]
    }

    private func notchMetrics(for screen: NSScreen) -> CGSize {
        let inset = screen.safeAreaInsets.top
        guard inset > 0 else { return CGSize(width: 184, height: 32) }
        let leftWidth = screen.auxiliaryTopLeftArea?.width ?? 0
        let rightWidth = screen.auxiliaryTopRightArea?.width ?? 0
        guard leftWidth > 0, rightWidth > 0 else { return CGSize(width: 184, height: inset) }
        return CGSize(width: screen.frame.width - leftWidth - rightWidth + 4, height: inset)
    }
}

private final class InputReader {
    private let controller: NotchController
    private var buffer = Data()

    init(controller: NotchController) {
        self.controller = controller
    }

    func start() {
        FileHandle.standardInput.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            if data.isEmpty {
                DispatchQueue.main.async {
                    NSApplication.shared.terminate(nil)
                }
                return
            }
            self?.consume(data)
        }
    }

    private func consume(_ data: Data) {
        buffer.append(data)
        while let newline = buffer.firstIndex(of: 0x0A) {
            let line = buffer.prefix(upTo: newline)
            buffer.removeSubrange(...newline)
            guard !line.isEmpty,
                  let command = try? JSONDecoder().decode(HelperCommand.self, from: line),
                  command.command == "status",
                  let payload = command.payload else {
                continue
            }
            DispatchQueue.main.async { [weak controller] in
                controller?.apply(payload)
            }
        }
    }
}

private let application = NSApplication.shared
application.setActivationPolicy(.accessory)
private let controller = NotchController()
private let inputReader = InputReader(controller: controller)
inputReader.start()
application.run()
