import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

// msg-agent Computer Use 原生 helper。
// 每次调用执行一个动作并输出一行 JSON，避免长期驻留进程持有过期的 AX 元素。
// 截图只截取单个窗口并压成 JPEG，减少 Agent 与磁盘的负担。

private let helperVersion = "1.0.0"
private let defaultMaxElements = 800
private let defaultMaxDepth = 10
private let maxTextLength = 10_000
private let maxValuePreview = 800

private struct HelperError: Error, LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

private func emit(_ payload: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: payload, options: []),
          let line = String(data: data, encoding: .utf8) else {
        print("{\"ok\":false,\"error\":\"结果序列化失败\"}")
        return
    }
    print(line)
}

private func fail(_ message: String, code: String? = nil) -> Never {
    var payload: [String: Any] = ["ok": false, "error": message]
    if let code { payload["code"] = code }
    emit(payload)
    exit(1)
}

private func arguments() -> [String: Any] {
    guard CommandLine.arguments.count >= 3,
          let data = CommandLine.arguments[2].data(using: .utf8),
          let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
        return [:]
    }
    return object
}

private func stringArg(_ args: [String: Any], _ key: String) -> String? {
    guard let value = args[key] as? String else { return nil }
    let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
    return trimmed.isEmpty ? nil : trimmed
}

private func intArg(_ args: [String: Any], _ key: String, default fallback: Int) -> Int {
    if let value = args[key] as? Int { return value }
    if let value = args[key] as? NSNumber { return value.intValue }
    if let value = args[key] as? String, let parsed = Int(value) { return parsed }
    return fallback
}

private func doubleArg(_ args: [String: Any], _ key: String) -> Double? {
    if let value = args[key] as? Double { return value }
    if let value = args[key] as? NSNumber { return value.doubleValue }
    if let value = args[key] as? String, let parsed = Double(value) { return parsed }
    return nil
}

private func boolArg(_ args: [String: Any], _ key: String, default fallback: Bool = false) -> Bool {
    if let value = args[key] as? Bool { return value }
    if let value = args[key] as? NSNumber { return value.boolValue }
    return fallback
}

private func copyAttribute(_ element: AXUIElement, _ attribute: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success else { return nil }
    return value
}

private func attributeString(_ element: AXUIElement, _ attribute: String) -> String? {
    guard let value = copyAttribute(element, attribute) else { return nil }
    if let text = value as? String { return text }
    if let number = value as? NSNumber { return number.stringValue }
    if CFGetTypeID(value) == AXValueGetTypeID() {
        let axValue = unsafeBitCast(value, to: AXValue.self)
        switch AXValueGetType(axValue) {
        case .cgPoint:
            var point = CGPoint.zero
            if AXValueGetValue(axValue, .cgPoint, &point) {
                return "\(Int(point.x.rounded())),\(Int(point.y.rounded()))"
            }
        case .cgSize:
            var size = CGSize.zero
            if AXValueGetValue(axValue, .cgSize, &size) {
                return "\(Int(size.width.rounded())),\(Int(size.height.rounded()))"
            }
        case .cfRange:
            var range = CFRange()
            if AXValueGetValue(axValue, .cfRange, &range) {
                return "\(range.location),\(range.length)"
            }
        default:
            break
        }
    }
    return nil
}

private func attributeInt(_ element: AXUIElement, _ attribute: String) -> Int? {
    guard let value = copyAttribute(element, attribute) else { return nil }
    if let number = value as? NSNumber { return number.intValue }
    if let text = value as? String { return Int(text) }
    return nil
}

private func attributeBool(_ element: AXUIElement, _ attribute: String) -> Bool? {
    guard let value = copyAttribute(element, attribute) else { return nil }
    if let number = value as? NSNumber { return number.boolValue }
    if let text = value as? String { return text == "1" || text.lowercased() == "true" }
    return nil
}

private func attributePoint(_ element: AXUIElement, _ attribute: String) -> CGPoint? {
    guard let value = copyAttribute(element, attribute), CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
    let axValue = unsafeBitCast(value, to: AXValue.self)
    guard AXValueGetType(axValue) == .cgPoint else { return nil }
    var point = CGPoint.zero
    guard AXValueGetValue(axValue, .cgPoint, &point) else { return nil }
    return point
}

private func attributeSize(_ element: AXUIElement, _ attribute: String) -> CGSize? {
    guard let value = copyAttribute(element, attribute), CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
    let axValue = unsafeBitCast(value, to: AXValue.self)
    guard AXValueGetType(axValue) == .cgSize else { return nil }
    var size = CGSize.zero
    guard AXValueGetValue(axValue, .cgSize, &size) else { return nil }
    return size
}

private func childElements(_ element: AXUIElement) -> [AXUIElement] {
    guard let value = copyAttribute(element, kAXChildrenAttribute as String) else { return [] }
    return value as? [AXUIElement] ?? []
}

private func actionNames(_ element: AXUIElement) -> [String] {
    var names: CFArray?
    guard AXUIElementCopyActionNames(element, &names) == .success else { return [] }
    return names as? [String] ?? []
}

private func role(_ element: AXUIElement) -> String {
    attributeString(element, kAXRoleAttribute as String) ?? ""
}

private func appElement(for application: NSRunningApplication) -> AXUIElement {
    AXUIElementCreateApplication(application.processIdentifier)
}

private func runningApplications() -> [NSRunningApplication] {
    NSWorkspace.shared.runningApplications.filter { application in
        application.activationPolicy == .regular
            && application.processIdentifier > 0
            && !application.isTerminated
    }
}

private func appInfo(_ application: NSRunningApplication) -> [String: Any] {
    var info: [String: Any] = [
        "name": application.localizedName ?? "",
        "pid": Int(application.processIdentifier),
        "bundleId": application.bundleIdentifier ?? "",
        "active": application.isActive,
        "hidden": application.isHidden,
        "policy": "regular",
    ]
    if let url = application.bundleURL?.path { info["path"] = url }
    let app = appElement(for: application)
    if let windows = copyAttribute(app, kAXWindowsAttribute as String) as? [AXUIElement] {
        info["windowCount"] = windows.count
    }
    return info
}

private func resolveApplication(_ requested: String?) throws -> NSRunningApplication {
    let applications = runningApplications()
    if let requested, !requested.isEmpty {
        if let pid = Int(requested),
           let match = applications.first(where: { $0.processIdentifier == pid }) {
            return match
        }
        if let exact = applications.first(where: { $0.bundleIdentifier == requested }) {
            return exact
        }
        let needle = requested.lowercased()
        if let exact = applications.first(where: {
            ($0.localizedName ?? "").lowercased() == needle
                || ($0.bundleIdentifier ?? "").lowercased() == needle
        }) {
            return exact
        }
        if let partial = applications.first(where: {
            ($0.localizedName ?? "").lowercased().contains(needle)
                || ($0.bundleIdentifier ?? "").lowercased().contains(needle)
        }) {
            return partial
        }
        throw HelperError(message: "找不到正在运行的应用「\(requested)」")
    }
    if let frontmost = NSWorkspace.shared.frontmostApplication,
       frontmost.activationPolicy == .regular,
       frontmost.processIdentifier > 0 {
        return frontmost
    }
    throw HelperError(message: "没有可操作的前台应用")
}

private func windowElements(_ app: AXUIElement) -> [AXUIElement] {
    if let windows = copyAttribute(app, kAXWindowsAttribute as String) as? [AXUIElement], !windows.isEmpty {
        return windows
    }
    return childElements(app).filter { role($0) == (kAXWindowRole as String) }
}

private func focusedWindow(_ app: AXUIElement) -> AXUIElement? {
    guard let value = copyAttribute(app, kAXFocusedWindowAttribute as String) else { return nil }
    return unsafeBitCast(value, to: AXUIElement.self)
}

private func focusedElement(_ app: AXUIElement) -> AXUIElement? {
    guard let value = copyAttribute(app, kAXFocusedUIElementAttribute as String) else { return nil }
    return unsafeBitCast(value, to: AXUIElement.self)
}

private func sameElement(_ left: AXUIElement, _ right: AXUIElement) -> Bool {
    CFEqual(left, right)
}

private func isSecureField(_ element: AXUIElement) -> Bool {
    let currentRole = role(element)
    let subrole = attributeString(element, kAXSubroleAttribute as String) ?? ""
    return currentRole == "AXSecureTextField"
        || subrole == "AXSecureTextField"
        || attributeBool(element, "AXProtectedContent") == true
}

private func elementDescription(_ element: AXUIElement, ref: String, depth: Int) -> [String: Any] {
    var item: [String: Any] = ["ref": ref, "depth": depth]
    let secure = isSecureField(element)
    let names: [(String, String)] = [
        (kAXRoleAttribute as String, "role"),
        (kAXSubroleAttribute as String, "subrole"),
        (kAXTitleAttribute as String, "title"),
        (kAXDescriptionAttribute as String, "description"),
        (kAXHelpAttribute as String, "help"),
        (kAXIdentifierAttribute as String, "identifier"),
        (kAXPlaceholderValueAttribute as String, "placeholder"),
    ]
    for (attribute, key) in names {
        if let value = attributeString(element, attribute), !value.isEmpty {
            item[key] = String(value.prefix(maxValuePreview))
        }
    }
    if !secure, let value = attributeString(element, kAXValueAttribute as String), !value.isEmpty {
        item["value"] = String(value.prefix(maxValuePreview))
    }
    if let enabled = attributeBool(element, kAXEnabledAttribute as String) { item["enabled"] = enabled }
    if let focused = attributeBool(element, kAXFocusedAttribute as String), focused { item["focused"] = true }
    if let selected = attributeBool(element, kAXSelectedAttribute as String), selected { item["selected"] = true }
    if let point = attributePoint(element, kAXPositionAttribute as String) {
        item["x"] = Int(point.x.rounded())
        item["y"] = Int(point.y.rounded())
    }
    if let size = attributeSize(element, kAXSizeAttribute as String) {
        item["w"] = Int(size.width.rounded())
        item["h"] = Int(size.height.rounded())
    }
    let actions = actionNames(element)
    if !actions.isEmpty { item["actions"] = actions }
    return item
}

private func buildTree(application: NSRunningApplication, maxDepth: Int, maxElements: Int, windowId: Int = 0) -> [String: Any] {
    let app = appElement(for: application)
    let allWindows = windowElements(app)
    var indexedWindows = allWindows.enumerated().filter { _, window in
        windowId <= 0 || attributeInt(window, "AXWindowNumber") == windowId
    }
    if windowId > 0 && indexedWindows.isEmpty {
        indexedWindows = Array(allWindows.enumerated())
    }
    let windows = indexedWindows.map { $0.element }
    let focused = focusedWindow(app)
    var elements: [[String: Any]] = []
    var truncated = false

    func walk(_ element: AXUIElement, ref: String, depth: Int) {
        if elements.count >= maxElements {
            truncated = true
            return
        }
        elements.append(elementDescription(element, ref: ref, depth: depth))
        if depth >= maxDepth {
            let children = childElements(element)
            if !children.isEmpty { truncated = true }
            return
        }
        let children = childElements(element)
        for (index, child) in children.enumerated() {
            if elements.count >= maxElements {
                truncated = true
                return
            }
            walk(child, ref: "\(ref).\(index)", depth: depth + 1)
        }
    }

    var windowPayloads: [[String: Any]] = []
    for (position, window) in windows.enumerated() {
        let index = indexedWindows[position].offset
        let ref = "\(index)"
        let isFocused = focused.map { sameElement($0, window) } ?? false
        var payload: [String: Any] = [
            "ref": ref,
            "focused": isFocused,
            "title": attributeString(window, kAXTitleAttribute as String) ?? "",
        ]
        if let point = attributePoint(window, kAXPositionAttribute as String) {
            payload["x"] = Int(point.x.rounded())
            payload["y"] = Int(point.y.rounded())
        }
        if let size = attributeSize(window, kAXSizeAttribute as String) {
            payload["w"] = Int(size.width.rounded())
            payload["h"] = Int(size.height.rounded())
        }
        windowPayloads.append(payload)
        walk(window, ref: ref, depth: 0)
    }

    var focusedWindowRef: String?
    if let focused {
        for (position, window) in windows.enumerated() where sameElement(focused, window) {
            focusedWindowRef = "\(indexedWindows[position].offset)"
            break
        }
    }

    return [
        "app": appInfo(application),
        "windows": windowPayloads,
        "focusedWindowRef": focusedWindowRef ?? (windowPayloads.isEmpty ? NSNull() : windowPayloads[0]["ref"] as Any),
        "elements": elements,
        "elementCount": elements.count,
        "truncated": truncated,
    ]
}

private func elementAt(_ app: AXUIElement, ref: String) -> AXUIElement? {
    if ref.isEmpty { return app }
    let parts = ref.split(separator: ".").compactMap { Int($0) }
    guard !parts.isEmpty else { return nil }
    let roots = windowElements(app)
    guard parts[0] >= 0, parts[0] < roots.count else { return nil }
    var current = roots[parts[0]]
    for index in parts.dropFirst() {
        let children = childElements(current)
        guard index >= 0, index < children.count else { return nil }
        current = children[index]
    }
    return current
}

private func requireRef(_ args: [String: Any]) throws -> String {
    guard let ref = stringArg(args, "ref") else {
        throw HelperError(message: "缺少元素 ref，请先调用 get_app_state 获取")
    }
    return ref
}

private func elementCenter(_ element: AXUIElement) -> CGPoint? {
    guard let point = attributePoint(element, kAXPositionAttribute as String),
          let size = attributeSize(element, kAXSizeAttribute as String) else { return nil }
    return CGPoint(x: point.x + size.width / 2, y: point.y + size.height / 2)
}

private func activate(_ application: NSRunningApplication) {
    if application.isActive { return }
    application.activate(options: [.activateIgnoringOtherApps])
    usleep(150_000)
}

private enum MouseButtonKind {
    case left
    case right
    case center
}

private func mouseButton(_ name: String?) -> MouseButtonKind {
    switch (name ?? "left").lowercased() {
    case "right": return .right
    case "middle", "center": return .center
    default: return .left
    }
}

private func postMouseClick(at point: CGPoint, button: MouseButtonKind = .left, clickCount: Int = 1) {
    let count = max(1, min(clickCount, 3))
    let (downType, upType, cgButton): (CGEventType, CGEventType, CGMouseButton) = {
        switch button {
        case .left: return (.leftMouseDown, .leftMouseUp, .left)
        case .right: return (.rightMouseDown, .rightMouseUp, .right)
        case .center: return (.otherMouseDown, .otherMouseUp, .center)
        }
    }()
    for click in 1...count {
        if let down = CGEvent(mouseEventSource: nil, mouseType: downType, mouseCursorPosition: point, mouseButton: cgButton) {
            down.setIntegerValueField(.mouseEventClickState, value: Int64(click))
            down.post(tap: .cghidEventTap)
        }
        usleep(35_000)
        if let up = CGEvent(mouseEventSource: nil, mouseType: upType, mouseCursorPosition: point, mouseButton: cgButton) {
            up.setIntegerValueField(.mouseEventClickState, value: Int64(click))
            up.post(tap: .cghidEventTap)
        }
        usleep(45_000)
    }
}

private func clickElement(_ element: AXUIElement, application: NSRunningApplication, args: [String: Any]) throws -> [String: Any] {
    let button = mouseButton(stringArg(args, "button"))
    let clickCount = intArg(args, "clickCount", default: 1)
    if button == .left && clickCount == 1 {
        for action in [kAXPressAction as String, kAXConfirmAction as String] {
            if actionNames(element).contains(action) {
                let result = AXUIElementPerformAction(element, action as CFString)
                if result == .success {
                    return ["ok": true, "mode": "ax", "action": action]
                }
            }
        }
    }
    guard let point = elementCenter(element) else {
        throw HelperError(message: "元素没有可点击的位置，请使用坐标点击")
    }
    activate(application)
    postMouseClick(at: point, button: button, clickCount: clickCount)
    return ["ok": true, "mode": "cgEvent", "x": Int(point.x.rounded()), "y": Int(point.y.rounded())]
}

private let keyCodes: [String: CGKeyCode] = [
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9,
    "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17,
    "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25, "7": 26,
    "-": 27, "8": 28, "0": 29, "]": 30, "o": 31, "u": 32, "[": 33, "i": 34, "p": 35,
    "l": 37, "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42, ",": 43, "/": 44, "n": 45,
    "m": 46, ".": 47, "`": 50,
    "return": 36, "enter": 36, "tab": 48, "space": 49, "delete": 51, "backspace": 51,
    "escape": 53, "esc": 53, "left": 123, "right": 124, "down": 125, "up": 126,
    "home": 115, "end": 119, "pageup": 116, "pagedown": 121, "forwarddelete": 117,
    "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100,
    "f9": 101, "f10": 109, "f11": 103, "f12": 111,
]

private func modifierFlags(_ token: String) -> CGEventFlags? {
    switch token {
    case "cmd", "command", "meta", "commandorcontrol": return .maskCommand
    case "ctrl", "control": return .maskControl
    case "alt", "option", "opt": return .maskAlternate
    case "shift": return .maskShift
    case "fn": return .maskSecondaryFn
    default: return nil
    }
}

private func postUnicodeChunk(_ chunk: [UInt16], flags: CGEventFlags) {
    if let down = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true) {
        down.flags = flags
        chunk.withUnsafeBufferPointer { buffer in
            down.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: buffer.baseAddress!)
        }
        down.post(tap: .cghidEventTap)
    }
    if let up = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false) {
        up.flags = flags
        chunk.withUnsafeBufferPointer { buffer in
            up.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: buffer.baseAddress!)
        }
        up.post(tap: .cghidEventTap)
    }
    usleep(15_000)
}

private func postUnicode(_ text: String, flags: CGEventFlags = []) {
    // CGEvent 单次最多 20 个 UTF-16 单元；按 Character 累加，避免从 emoji 的代理对中间截断。
    var chunk: [UInt16] = []
    for character in text {
        let units = Array(String(character).utf16)
        if !chunk.isEmpty && chunk.count + units.count > 20 {
            postUnicodeChunk(chunk, flags: flags)
            chunk = []
        }
        chunk.append(contentsOf: units)
    }
    if !chunk.isEmpty { postUnicodeChunk(chunk, flags: flags) }
}

private func postKey(_ spec: String) throws -> [String: Any] {
    let tokens = spec.split(separator: "+").map { String($0).trimmingCharacters(in: .whitespaces).lowercased() }
    guard let keyToken = tokens.last, !keyToken.isEmpty else {
        throw HelperError(message: "按键不能为空")
    }
    var flags: CGEventFlags = []
    for token in tokens.dropLast() {
        guard let flag = modifierFlags(token) else {
            throw HelperError(message: "不支持的修饰键「\(token)」")
        }
        flags.insert(flag)
    }
    if let keyCode = keyCodes[keyToken] {
        if let down = CGEvent(keyboardEventSource: nil, virtualKey: keyCode, keyDown: true) {
            down.flags = flags
            down.post(tap: .cghidEventTap)
        }
        if let up = CGEvent(keyboardEventSource: nil, virtualKey: keyCode, keyDown: false) {
            up.flags = flags
            up.post(tap: .cghidEventTap)
        }
        return ["ok": true, "mode": "keyCode", "key": keyToken]
    }
    guard keyToken.count == 1 else {
        throw HelperError(message: "不支持的按键「\(keyToken)」")
    }
    postUnicode(keyToken, flags: flags)
    return ["ok": true, "mode": "unicode", "key": keyToken]
}

private func capturePNG(windowID: CGWindowID) -> CGImage? {
    CGWindowListCreateImage(.null, .optionIncludingWindow, windowID, [.boundsIgnoreFraming, .bestResolution])
}

private func resize(_ image: CGImage, maxWidth: Int) -> CGImage {
    guard maxWidth > 0, image.width > maxWidth else { return image }
    let scale = CGFloat(maxWidth) / CGFloat(image.width)
    let width = maxWidth
    let height = max(1, Int((CGFloat(image.height) * scale).rounded()))
    guard let context = CGContext(
        data: nil,
        width: width,
        height: height,
        bitsPerComponent: 8,
        bytesPerRow: 0,
        space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ) else { return image }
    context.interpolationQuality = .high
    context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    return context.makeImage() ?? image
}

private func jpegData(_ image: CGImage, quality: Double) -> Data? {
    let representation = NSBitmapImageRep(cgImage: image)
    return representation.representation(using: .jpeg, properties: [.compressionFactor: max(0.2, min(quality, 1.0))])
}

private struct WindowTarget {
    let id: CGWindowID
    let pid: pid_t
    let appName: String
    let title: String
    let bounds: CGRect
}

private func screenWindows() -> [[String: Any]] {
    guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else {
        return []
    }
    return list
}

private func targetWindow(args: [String: Any]) throws -> WindowTarget {
    let windows = screenWindows().filter { window in
        guard let layer = window[kCGWindowLayer as String] as? NSNumber, layer.intValue == 0 else { return false }
        guard let bounds = window[kCGWindowBounds as String] as? [String: Any],
              let width = (bounds["Width"] as? NSNumber)?.doubleValue,
              let height = (bounds["Height"] as? NSNumber)?.doubleValue,
              width > 1, height > 1 else { return false }
        guard let alpha = window[kCGWindowAlpha as String] as? NSNumber, alpha.doubleValue > 0.01 else { return false }
        return true
    }
    let requestedWindow = intArg(args, "windowId", default: 0)
    let application = try resolveApplication(stringArg(args, "app"))
    let requestedBundle = application.bundleIdentifier ?? ""
    let pid = application.processIdentifier
    let selected: [String: Any]?
    if requestedWindow > 0 {
        selected = windows.first { ($0[kCGWindowNumber as String] as? NSNumber)?.intValue == requestedWindow }
    } else {
        selected = windows.first { ($0[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == pid }
    }
    guard let selected,
          let number = (selected[kCGWindowNumber as String] as? NSNumber)?.uint32Value,
          let boundsDict = selected[kCGWindowBounds as String] as? [String: Any],
          let x = (boundsDict["X"] as? NSNumber)?.doubleValue,
          let y = (boundsDict["Y"] as? NSNumber)?.doubleValue,
          let width = (boundsDict["Width"] as? NSNumber)?.doubleValue,
          let height = (boundsDict["Height"] as? NSNumber)?.doubleValue else {
        throw HelperError(message: "找不到应用「\(application.localizedName ?? requestedBundle)」的可见窗口")
    }
    return WindowTarget(
        id: number,
        pid: pid,
        appName: application.localizedName ?? requestedBundle,
        title: (selected[kCGWindowName as String] as? String) ?? "",
        bounds: CGRect(x: x, y: y, width: width, height: height)
    )
}

private func captureScreenshot(args: [String: Any]) throws -> [String: Any] {
    guard CGPreflightScreenCaptureAccess() else {
        throw HelperError(message: "没有屏幕录制权限。请到「系统设置 → 隐私与安全性 → 屏幕录制」勾选 msg-agent（开发版为 Electron / computer-use-helper）后重试")
    }
    let target = try targetWindow(args: args)
    guard let image = capturePNG(windowID: target.id) else {
        throw HelperError(message: "截图失败：系统未返回窗口图像")
    }
    let maxWidth = max(320, min(intArg(args, "maxWidth", default: 1280), 2560))
    let quality = max(0.3, min(doubleArg(args, "quality") ?? 0.72, 0.95))
    let resized = resize(image, maxWidth: maxWidth)
    guard let data = jpegData(resized, quality: quality) else {
        throw HelperError(message: "截图编码失败")
    }
    return [
        "ok": true,
        "mimeType": "image/jpeg",
        "format": "jpeg",
        "data": data.base64EncodedString(),
        "bytes": data.count,
        "width": resized.width,
        "height": resized.height,
        "windowId": Int(target.id),
        "app": target.appName,
        "title": target.title,
        "bounds": [
            "x": Int(target.bounds.origin.x.rounded()),
            "y": Int(target.bounds.origin.y.rounded()),
            "w": Int(target.bounds.width.rounded()),
            "h": Int(target.bounds.height.rounded()),
        ],
    ]
}

private func runAction(_ args: [String: Any]) throws -> [String: Any] {
    guard let action = stringArg(args, "action") else {
        throw HelperError(message: "缺少 action")
    }
    let application = try resolveApplication(stringArg(args, "app"))
    let app = appElement(for: application)

    switch action {
    case "click":
        if let ref = stringArg(args, "ref") {
            guard let element = elementAt(app, ref: ref) else {
                throw HelperError(message: "元素 ref 已失效，请重新获取 get_app_state")
            }
            return try clickElement(element, application: application, args: args)
        }
        guard let x = doubleArg(args, "x"), let y = doubleArg(args, "y") else {
            throw HelperError(message: "click 需要 ref，或 x/y 坐标")
        }
        activate(application)
        postMouseClick(
            at: CGPoint(x: x, y: y),
            button: mouseButton(stringArg(args, "button")),
            clickCount: intArg(args, "clickCount", default: 1)
        )
        return ["ok": true, "mode": "cgEvent", "x": Int(x.rounded()), "y": Int(y.rounded())]

    case "drag":
        guard let fromX = doubleArg(args, "fromX"), let fromY = doubleArg(args, "fromY"),
              let toX = doubleArg(args, "toX"), let toY = doubleArg(args, "toY") else {
            throw HelperError(message: "drag 需要 fromX/fromY/toX/toY 坐标")
        }
        activate(application)
        let from = CGPoint(x: fromX, y: fromY)
        let to = CGPoint(x: toX, y: toY)
        if let down = CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: from, mouseButton: .left) {
            down.post(tap: .cghidEventTap)
        }
        for step in 1...10 {
            let progress = CGFloat(step) / 10
            let point = CGPoint(x: from.x + (to.x - from.x) * progress, y: from.y + (to.y - from.y) * progress)
            if let drag = CGEvent(mouseEventSource: nil, mouseType: .leftMouseDragged, mouseCursorPosition: point, mouseButton: .left) {
                drag.post(tap: .cghidEventTap)
            }
            usleep(18_000)
        }
        if let up = CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: to, mouseButton: .left) {
            up.post(tap: .cghidEventTap)
        }
        return ["ok": true, "mode": "cgEvent", "from": ["x": Int(fromX), "y": Int(fromY)], "to": ["x": Int(toX), "y": Int(toY)]]

    case "type_text":
        let text = stringArg(args, "text") ?? ""
        guard !text.isEmpty else { throw HelperError(message: "text 不能为空") }
        guard text.count <= maxTextLength else { throw HelperError(message: "text 过长（上限 \(maxTextLength) 字符）") }
        if let ref = stringArg(args, "ref"),
           let element = elementAt(app, ref: ref) {
            guard !isSecureField(element) else {
                throw HelperError(message: "密码或安全输入框禁止由 Agent 输入")
            }
            let currentRole = role(element)
            let editableRoles = [kAXTextFieldRole as String, kAXTextAreaRole as String, kAXComboBoxRole as String, "AXSearchField"]
            if editableRoles.contains(currentRole),
               AXUIElementSetAttributeValue(element, kAXValueAttribute as CFString, text as CFTypeRef) == .success {
                return ["ok": true, "mode": "ax", "length": text.count]
            }
            _ = AXUIElementSetAttributeValue(element, kAXFocusedAttribute as CFString, kCFBooleanTrue)
        }
        if let focused = focusedElement(app), isSecureField(focused) {
            throw HelperError(message: "密码或安全输入框禁止由 Agent 输入")
        }
        activate(application)
        postUnicode(text)
        return ["ok": true, "mode": "cgEvent", "length": text.count]

    case "press_key":
        guard let key = stringArg(args, "key") else { throw HelperError(message: "key 不能为空") }
        activate(application)
        return try postKey(key)

    case "scroll":
        let direction = (stringArg(args, "direction") ?? "down").lowercased()
        let amount = max(1, min(intArg(args, "amount", default: 480), 5000))
        let deltaX: Int32
        let deltaY: Int32
        switch direction {
        case "up": deltaX = 0; deltaY = Int32(amount)
        case "down": deltaX = 0; deltaY = Int32(-amount)
        case "left": deltaX = Int32(amount); deltaY = 0
        case "right": deltaX = Int32(-amount); deltaY = 0
        default: throw HelperError(message: "direction 只支持 up/down/left/right")
        }
        var point = NSEvent.mouseLocation
        point.y = NSScreen.main.map { $0.frame.height - point.y } ?? point.y
        if let ref = stringArg(args, "ref"), let element = elementAt(app, ref: ref), let center = elementCenter(element) {
            point = center
        }
        activate(application)
        if let event = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2, wheel1: deltaY, wheel2: deltaX, wheel3: 0) {
            event.location = point
            event.post(tap: .cghidEventTap)
        }
        return ["ok": true, "direction": direction, "amount": amount]

    case "set_value":
        let ref = try requireRef(args)
        guard let element = elementAt(app, ref: ref) else {
            throw HelperError(message: "元素 ref 已失效，请重新获取 get_app_state")
        }
        guard !isSecureField(element) else {
            throw HelperError(message: "密码或安全输入框禁止由 Agent 写入")
        }
        guard let value = args["value"] as? String else { throw HelperError(message: "value 必须是字符串") }
        let result = AXUIElementSetAttributeValue(element, kAXValueAttribute as CFString, value as CFTypeRef)
        guard result == .success else {
            throw HelperError(message: "设置 value 失败（AXError \(result.rawValue)）。可尝试 click 后 type_text")
        }
        return ["ok": true, "mode": "ax", "length": value.count]

    case "perform_secondary_action":
        let ref = try requireRef(args)
        guard let element = elementAt(app, ref: ref) else {
            throw HelperError(message: "元素 ref 已失效，请重新获取 get_app_state")
        }
        let available = actionNames(element)
        let requested = stringArg(args, "secondaryAction") ?? stringArg(args, "name")
        guard let requested else {
            throw HelperError(message: available.isEmpty ? "该元素没有可用动作" : "请指定 action，可选：\(available.joined(separator: ", "))")
        }
        guard available.contains(requested) else {
            throw HelperError(message: "元素不支持动作「\(requested)」，可选：\(available.joined(separator: ", "))")
        }
        let result = AXUIElementPerformAction(element, requested as CFString)
        guard result == .success else {
            throw HelperError(message: "执行动作失败（AXError \(result.rawValue)）")
        }
        return ["ok": true, "mode": "ax", "action": requested]

    default:
        throw HelperError(message: "未知动作「\(action)」")
    }
}

private func permissionPayload(request: Bool) -> [String: Any] {
    var accessibility = AXIsProcessTrusted()
    var screenRecording = CGPreflightScreenCaptureAccess()
    if request {
        let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
        accessibility = AXIsProcessTrustedWithOptions(options)
        if !screenRecording {
            screenRecording = CGRequestScreenCaptureAccess()
        }
    }
    let frontmost = NSWorkspace.shared.frontmostApplication
    var payload: [String: Any] = [
        "ok": true,
        "version": helperVersion,
        "accessibility": accessibility,
        "screenRecording": screenRecording,
        "platform": "darwin",
        "requested": request,
    ]
    if let frontmost {
        payload["frontmostApp"] = [
            "name": frontmost.localizedName ?? "",
            "bundleId": frontmost.bundleIdentifier ?? "",
            "pid": Int(frontmost.processIdentifier),
        ]
    }
    return payload
}

do {
    let command = CommandLine.arguments.count >= 2 ? CommandLine.arguments[1] : "status"
    let args = arguments()
    switch command {
    case "status":
        emit(permissionPayload(request: boolArg(args, "request")))
    case "list-apps":
        let applications = runningApplications().map(appInfo).sorted { left, right in
            let leftActive = (left["active"] as? Bool) == true
            let rightActive = (right["active"] as? Bool) == true
            if leftActive != rightActive { return leftActive }
            return ((left["name"] as? String) ?? "") < ((right["name"] as? String) ?? "")
        }
        emit(["ok": true, "apps": applications, "count": applications.count])
    case "get-app-state":
        guard AXIsProcessTrusted() else {
            throw HelperError(message: "没有辅助功能权限。请到「系统设置 → 隐私与安全性 → 辅助功能」勾选 msg-agent（开发版为 Electron / computer-use-helper）后重试")
        }
        let application = try resolveApplication(stringArg(args, "app"))
        let maxDepth = max(1, min(intArg(args, "maxDepth", default: defaultMaxDepth), 20))
        let maxElements = max(20, min(intArg(args, "maxElements", default: defaultMaxElements), 2000))
        let requestedWindow = intArg(args, "windowId", default: 0)
        var payload = buildTree(application: application, maxDepth: maxDepth, maxElements: maxElements, windowId: requestedWindow)
        payload["ok"] = true
        emit(payload)
    case "screenshot":
        var payload = try captureScreenshot(args: args)
        payload["ok"] = true
        emit(payload)
    case "action":
        var payload = try runAction(args)
        payload["ok"] = true
        emit(payload)
    default:
        throw HelperError(message: "未知命令「\(command)」")
    }
} catch {
    fail(error.localizedDescription)
}
