import AppKit
import Foundation

private struct ModifierState {
    var isPressed = false
    var isChorded = false
    var lastTapAt: TimeInterval = 0
}

private let doubleTapInterval: TimeInterval = 0.4
private var states: [String: ModifierState] = [
    "Command": ModifierState(),
    "Control": ModifierState(),
    "Option": ModifierState(),
]

private func modifier(for keyCode: UInt16) -> (name: String, flag: NSEvent.ModifierFlags)? {
    switch keyCode {
    case 54, 55: return ("Command", .command)
    case 59, 62: return ("Control", .control)
    case 58, 61: return ("Option", .option)
    default: return nil
    }
}

private func emitTap(modifier: String, count: Int) {
    let payload: [String: Any] = ["modifier": modifier, "count": count]
    guard let data = try? JSONSerialization.data(withJSONObject: payload),
          let line = String(data: data, encoding: .utf8) else { return }
    FileHandle.standardOutput.write(Data("\(line)\n".utf8))
}

private func markPressedModifiersChorded() {
    for name in Array(states.keys) where states[name]?.isPressed == true {
        states[name]?.isChorded = true
    }
}

private func handle(_ event: NSEvent) {
    if event.type == .keyDown {
        markPressedModifiersChorded()
        return
    }

    guard event.type == .flagsChanged,
          let current = modifier(for: event.keyCode) else { return }
    let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
    let isPressed = flags.contains(current.flag)

    if isPressed {
        markPressedModifiersChorded()
        let otherFlags: NSEvent.ModifierFlags = [.command, .control, .option, .shift]
        let hasOtherModifier = !flags.subtracting(current.flag).intersection(otherFlags).isEmpty
        states[current.name]?.isPressed = true
        states[current.name]?.isChorded = hasOtherModifier
        return
    }

    guard var state = states[current.name], state.isPressed else { return }
    state.isPressed = false
    if state.isChorded {
        state.isChorded = false
        states[current.name] = state
        return
    }

    let now = ProcessInfo.processInfo.systemUptime
    let isDoubleTap = state.lastTapAt > 0 && now - state.lastTapAt <= doubleTapInterval
    state.lastTapAt = isDoubleTap ? 0 : now
    states[current.name] = state
    emitTap(modifier: current.name, count: isDoubleTap ? 2 : 1)
}

let eventMask: NSEvent.EventTypeMask = [.flagsChanged, .keyDown]
guard let eventMonitor = NSEvent.addGlobalMonitorForEvents(matching: eventMask, handler: handle) else {
    FileHandle.standardError.write(Data("无法启动全局修饰键监听\n".utf8))
    exit(1)
}

withExtendedLifetime(eventMonitor) {
    RunLoop.main.run()
}
