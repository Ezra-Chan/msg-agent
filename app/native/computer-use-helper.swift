import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

// msg-agent Computer Use 原生 helper。
// 每次调用执行一个动作并输出一行 JSON，避免长期驻留进程持有过期的 AX 元素。
// 截图只截取单个窗口并压成 JPEG，减少 Agent 与磁盘的负担。

private let helperVersion = "1.3.0"
private let defaultMaxElements = 800
private let defaultMaxDepth = 20
private let maxTextLength = 10_000
private let maxValuePreview = 300
// 单次快照的返回预算。界面快照会整段进入模型上下文，几万 token 的快照会让每一步都变慢，
// 所以按“序列化后的字节数”截断，而不是只按元素个数。
private let defaultMaxResultBytes = 64_000
private let snapshotVersion = 1
private let maxSnapshotFiles = 40

private struct HelperError: Error, LocalizedError {
    let message: String
    let code: String?
    let retry: String?
    let details: [String: Any]?

    init(message: String, code: String? = nil, retry: String? = nil, details: [String: Any]? = nil) {
        self.message = message
        self.code = code
        self.retry = retry
        self.details = details
    }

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

private func fail(_ message: String, code: String? = nil, retry: String? = "safe", details: [String: Any]? = nil) -> Never {
    var payload: [String: Any] = ["ok": false, "error": message]
    if let code { payload["code"] = code }
    if let retry { payload["retry"] = retry }
    if let details { payload["details"] = details }
    emit(payload)
    exit(1)
}

// 动作用来核对“这一步到底有没有把别的应用换到前台”。value 在动作开始时写入，
// 成功后由 main 里的 action 分支补上 after/changed；出错时挂在 error.details.focus 上。
private var actionFocusBefore: [String: Any]?

private func frontmostSnapshot() -> [String: Any] {
    guard let app = NSWorkspace.shared.frontmostApplication else { return [:] }
    return [
        "pid": Int(app.processIdentifier),
        "name": app.localizedName ?? "",
        "bundleId": app.bundleIdentifier ?? "",
    ]
}

private func focusPayload(before: [String: Any], requested: Bool) -> [String: Any] {
    let after = frontmostSnapshot()
    let changed = (before["pid"] as? Int) != (after["pid"] as? Int)
    return [
        "before": before,
        "after": after,
        "requested": requested,
        "changed": changed,
        // requested 为 false 却变了，说明是 AXPress 或目标应用自己把窗口提到了前面。
        "unexpected": changed && !requested,
    ]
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

// 快照只存指纹，不存整棵树：动作时按 ref 回到当前界面重新解析，再比对指纹。
// 这样 UI 变化时能明确报 STALE_REF，而不是悄悄点到隔壁元素。
private struct SnapshotElement: Codable {
    let role: String
    let title: String?
    let description: String?
    let identifier: String?
    let x: Int?
    let y: Int?
    let w: Int?
    let h: Int?
}

private struct SnapshotFile: Codable {
    let version: Int
    let id: String
    let app: String
    let pid: Int
    let createdAt: Double
    let elements: [String: SnapshotElement]
}

private func snapshotDirectory(_ args: [String: Any]) -> URL {
    let fallback = (NSTemporaryDirectory() as NSString).appendingPathComponent("msg-agent-computer-use/snapshots")
    let directory = URL(fileURLWithPath: stringArg(args, "stateDir") ?? fallback, isDirectory: true)
    try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    try? FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: directory.path)
    return directory
}

// 6 位 36 进制（约 21.7 亿种）足够区分最近的快照；ref 里每多一个字符都会放大 token 成本。
private func newSnapshotId() -> String {
    let raw = String(Int.random(in: 0..<2_176_782_336), radix: 36)
    return String(repeating: "0", count: max(0, 6 - raw.count)) + raw
}

private func snapshotElement(_ element: AXUIElement) -> SnapshotElement {
    let point = attributePoint(element, kAXPositionAttribute as String)
    let size = attributeSize(element, kAXSizeAttribute as String)
    return SnapshotElement(
        role: role(element),
        title: attributeString(element, kAXTitleAttribute as String).map { String($0.prefix(maxValuePreview)) },
        description: attributeString(element, kAXDescriptionAttribute as String).map { String($0.prefix(maxValuePreview)) },
        identifier: attributeString(element, kAXIdentifierAttribute as String).map { String($0.prefix(200)) },
        x: point.map { Int($0.x.rounded()) },
        y: point.map { Int($0.y.rounded()) },
        w: size.map { Int($0.width.rounded()) },
        h: size.map { Int($0.height.rounded()) }
    )
}

private func snapshotName(_ item: SnapshotElement) -> String {
    let title = (item.title ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let name = title.isEmpty ? (item.description ?? "") : title
    return String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(maxValuePreview))
}

private func elementName(_ element: AXUIElement) -> String {
    let title = (attributeString(element, kAXTitleAttribute as String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let name = title.isEmpty ? (attributeString(element, kAXDescriptionAttribute as String) ?? "") : title
    return String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(maxValuePreview))
}

private func writeSnapshot(_ snapshot: SnapshotFile, directory: URL) {
    guard let data = try? JSONEncoder().encode(snapshot) else { return }
    let url = directory.appendingPathComponent("\(snapshot.id).json")
    guard (try? data.write(to: url, options: .atomic)) != nil else { return }
    try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
    pruneSnapshots(directory: directory)
}

private func pruneSnapshots(directory: URL) {
    guard let files = try? FileManager.default.contentsOfDirectory(
        at: directory,
        includingPropertiesForKeys: [.contentModificationDateKey],
        options: [.skipsHiddenFiles]
    ) else { return }
    let dated = files.compactMap { url -> (URL, Date)? in
        guard url.pathExtension == "json",
              let date = (try? url.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate else { return nil }
        return (url, date)
    }.sorted { $0.1 > $1.1 }
    let cutoff = Date().addingTimeInterval(-24 * 3600)
    for (index, item) in dated.enumerated() {
        if index >= maxSnapshotFiles || item.1 < cutoff {
            try? FileManager.default.removeItem(at: item.0)
        }
    }
}

private func loadSnapshot(id: String, directory: URL) -> SnapshotFile? {
    let url = directory.appendingPathComponent("\(id).json")
    guard let data = try? Data(contentsOf: url) else { return nil }
    return try? JSONDecoder().decode(SnapshotFile.self, from: data)
}

private func splitRef(_ raw: String) -> (snapshotId: String?, path: String) {
    let value = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let dot = value.firstIndex(of: ".") else { return (nil, value) }
    let head = String(value[..<dot])
    let rest = String(value[value.index(after: dot)...])
    if head.hasPrefix("s"), head.count > 1 {
        return (String(head.dropFirst()), rest.isEmpty ? "0" : rest)
    }
    return (nil, value)
}

private func fingerprintMatches(_ element: AXUIElement, expected: SnapshotElement) -> Bool {
    guard role(element) == expected.role else { return false }
    let identifier = String((attributeString(element, kAXIdentifierAttribute as String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines).prefix(200))
    let expectedIdentifier = (expected.identifier ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    if !expectedIdentifier.isEmpty {
        return identifier == expectedIdentifier
    }
    return elementName(element) == snapshotName(expected)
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

// 浏览器默认只对“辅助技术”暴露网页内容。没有这个开关时，AX 树里只有窗口和工具栏，
// 页面元素一个都看不到，模型只能截图 + 坐标点击，又慢又会抢焦点。
private let webAccessibilityBundles: Set<String> = [
    "com.google.chrome", "com.google.chrome.beta", "com.google.chrome.canary",
    "org.chromium.chromium", "com.microsoft.edgemac", "com.brave.browser",
    "company.thebrowser.browser", "com.vivaldi.vivaldi", "com.operasoftware.opera",
    "com.apple.safari", "com.apple.safaritechnologypreview", "org.mozilla.firefox",
]

private func needsWebAccessibility(_ application: NSRunningApplication) -> Bool {
    let bundle = (application.bundleIdentifier ?? "").lowercased()
    if webAccessibilityBundles.contains(bundle) { return true }
    return bundle.contains("chromium")
}

// 读取/操作界面统一走这里：先确保浏览器把网页内容暴露出来，再返回应用元素。
private func preparedApp(for application: NSRunningApplication) -> AXUIElement {
    let app = appElement(for: application)
    guard needsWebAccessibility(application) else { return app }
    guard !windowElements(app).isEmpty else { return app }
    // Chromium / WebKit 收到开关后是异步建网页树的，实测约 2 秒；而且开关值停在 true 时
    // 再设一次 true 不会触发重建，必须先置 false 再置 true 才能强制重建。
    // 不重建就只能读到“只有工具栏”的精简树，模型会误以为页面上没有元素，退回截图找坐标。
    if webAreaScore(app).count < 1 {
        AXUIElementSetAttributeValue(app, "AXEnhancedUserInterface" as CFString, kCFBooleanFalse)
        usleep(120_000)
        AXUIElementSetAttributeValue(app, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
        _ = waitForWebArea(app, timeoutMs: 4_000)
    }
    return app
}

// AXWebArea 在精简树里也有一个空壳（通常只挂滚动条），不能拿“节点存在”当就绪，
// 要以 WebArea 子树里真的出现页面元素为准。
private func firstWebArea(_ element: AXUIElement, depth: Int) -> AXUIElement? {
    if role(element) == "AXWebArea" { return element }
    guard depth < 8 else { return nil }
    for child in childElements(element) {
        if let found = firstWebArea(child, depth: depth + 1) { return found }
    }
    return nil
}

// 统计 WebArea 子树里的“页面元素”数量。空壳只有滚动条，滚动条不算数。
private let structuralRoles: Set<String> = ["AXScrollBar", "AXScrollArea", "AXSplitter", "AXUnknown", "AXWindow"]

private func webAreaChildrenCount(_ element: AXUIElement, depth: Int) -> Int {
    guard depth < 8 else { return 0 }
    var total = 0
    for child in childElements(element) {
        if !structuralRoles.contains(role(child)) { total += 1 }
        total += webAreaChildrenCount(child, depth: depth + 1)
        if total > 400 { return total }
    }
    return total
}

// 浏览器窗口里页面元素的规模。
private func webAreaScore(_ app: AXUIElement) -> (found: Bool, count: Int) {
    for window in windowElements(app) {
        if let web = firstWebArea(window, depth: 0) {
            return (true, webAreaChildrenCount(web, depth: 0))
        }
    }
    return (false, 0)
}

// Chrome 是渐进式填充的：元素会一批批出现，所以要等到数量稳定下来，而不是一出现就开始读。
private func waitForWebArea(_ app: AXUIElement, timeoutMs: Int) -> Bool {
    let deadline = Date().addingTimeInterval(Double(timeoutMs) / 1000)
    var last = -1
    var stable = 0
    while Date() < deadline {
        usleep(200_000)
        let score = webAreaScore(app)
        guard score.found, score.count >= 1 else { last = -1; stable = 0; continue }
        if score.count == last {
            stable += 1
            if stable >= 3 { return true }
        } else {
            last = score.count
            stable = 0
        }
    }
    return false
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

// AX 树里每个元素都会带 AXScrollToVisible 这类“滚动到可见”动作，纯文本节点还带 AXShowMenu。
// 它们对“下一步做什么”没有价值，却是快照体积（和 token）的主要来源，统一压掉；
// 真正的可点击动作（AXPress 等）保留。
private let lowValueActions: Set<String> = ["AXScrollToVisible"]
private let textishRoles: Set<String> = ["AXStaticText", "AXGroup", "AXImage", "AXUnknown"]

private func describedActions(_ names: [String], role: String) -> [String] {
    let hasPress = names.contains("AXPress") || names.contains("AXConfirm")
    return names.filter { name in
        // 有些应用（如 Safari）会把自定义菜单项塞进动作列表，只有 AX* 才是真正的无障碍动作。
        guard name.hasPrefix("AX") else { return false }
        if lowValueActions.contains(name) { return false }
        if name == "AXShowMenu" && !hasPress && textishRoles.contains(role) { return false }
        return true
    }
}

private func elementDescription(
    _ element: AXUIElement,
    ref: String,
    role elementRole: String,
    actions: [String]
) -> [String: Any] {
    var item: [String: Any] = ["ref": ref]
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
    if secure {
        item["secure"] = true
    } else if let value = attributeString(element, kAXValueAttribute as String), !value.isEmpty {
        item["value"] = String(value.prefix(maxValuePreview))
    }
    // enabled=true 是绝大多数元素的默认状态，不写进结果可省掉每个元素约 20 字节。
    if let enabled = attributeBool(element, kAXEnabledAttribute as String), enabled == false {
        item["enabled"] = false
    }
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
    let meaningful = describedActions(actions, role: elementRole)
    if !meaningful.isEmpty { item["actions"] = meaningful }
    return item
}

// 估算一条元素写进 JSON 后的字节数，用于控制单次快照的体积。
private func estimatedJSONSize(_ item: [String: Any]) -> Int {
    var size = 10
    for (key, value) in item {
        size += key.utf8.count + 4
        switch value {
        case let text as String: size += text.utf8.count + 2
        case let list as [String]: size += list.reduce(2) { $0 + $1.utf8.count + 3 }
        default: size += 10
        }
    }
    return size
}

private let interactiveRoles: Set<String> = [
    "AXButton", "AXCheckBox", "AXRadioButton", "AXPopUpButton", "AXMenuButton",
    "AXComboBox", "AXTextField", "AXTextArea", "AXSearchField", "AXLink",
    "AXMenuItem", "AXTab", "AXSlider", "AXSwitch", "AXDisclosureTriangle",
    "AXOutline", "AXRow", "AXCell", "AXColorWell", "AXSegmentedControl",
]

private let actionableActions: Set<String> = ["AXPress", "AXConfirm", "AXIncrement", "AXDecrement", "AXPick", "AXOpen"]

private func actionIsMeaningful(_ names: [String]) -> Bool {
    names.contains { actionableActions.contains($0) }
}

private func isInteractiveElement(
    _ element: AXUIElement,
    role elementRole: String,
    actions: [String]
) -> Bool {
    if actionIsMeaningful(actions) { return true }
    if interactiveRoles.contains(elementRole) { return true }
    if attributeBool(element, kAXFocusedAttribute as String) == true { return true }
    if attributeBool(element, kAXSelectedAttribute as String) == true { return true }
    return false
}

private func buildTree(
    application: NSRunningApplication,
    maxDepth: Int,
    maxElements: Int,
    windowId: Int = 0,
    rootPath: String? = nil,
    stateDir: URL,
    interactiveOnly: Bool = false,
    skeleton: Bool = false,
    maxResultBytes: Int = defaultMaxResultBytes
) throws -> [String: Any] {
    let app = preparedApp(for: application)
    let allWindows = windowElements(app)
    var indexedWindows = allWindows.enumerated().filter { _, window in
        windowId <= 0 || attributeInt(window, "AXWindowNumber") == windowId
    }
    if windowId > 0 && indexedWindows.isEmpty {
        indexedWindows = Array(allWindows.enumerated())
    }
    let windows = indexedWindows.map { $0.element }
    let focused = focusedWindow(app)
    let snapshotId = newSnapshotId()
    let prefix = "s\(snapshotId)."
    var elements: [[String: Any]] = []
    var fingerprints: [String: SnapshotElement] = [:]
    var visited = 0
    var resultBytes = 0
    var truncated = false
    let depthLimit = skeleton ? min(maxDepth, 2) : maxDepth

    func walk(_ element: AXUIElement, path: String, depth: Int) {
        if visited >= maxElements || resultBytes >= maxResultBytes {
            truncated = true
            return
        }
        visited += 1
        let elementRole = role(element)
        let rawActions = actionNames(element)
        // 只保留模型真正会用到的元素：interactive 模式先做廉价的角色/动作判断，
        // 不相关的元素连属性都不读，省掉大量 AX 跨进程调用。
        if interactiveOnly && !isInteractiveElement(element, role: elementRole, actions: rawActions) {
            if depth < depthLimit {
                for (index, child) in childElements(element).enumerated() {
                    walk(child, path: "\(path).\(index)", depth: depth + 1)
                }
            } else if !childElements(element).isEmpty {
                truncated = true
            }
            return
        }
        let ref = prefix + path
        let item = elementDescription(element, ref: ref, role: elementRole, actions: rawActions)
        let size = estimatedJSONSize(item)
        if resultBytes + size > maxResultBytes {
            truncated = true
            return
        }
        resultBytes += size
        fingerprints[path] = snapshotElement(element)
        elements.append(item)
        if depth >= depthLimit {
            if !childElements(element).isEmpty { truncated = true }
            return
        }
        let children = childElements(element)
        for (index, child) in children.enumerated() {
            if visited >= maxElements || resultBytes >= maxResultBytes {
                truncated = true
                return
            }
            walk(child, path: "\(path).\(index)", depth: depth + 1)
        }
    }

    var windowPayloads: [[String: Any]] = []
    for (position, window) in windows.enumerated() {
        let index = indexedWindows[position].offset
        let isFocused = focused.map { sameElement($0, window) } ?? false
        var payload: [String: Any] = [
            "ref": prefix + "\(index)",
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
    }

    if let rootPath {
        guard let rootElement = elementAt(app, ref: rootPath) else {
            throw HelperError(
                message: "元素 ref 已失效（快照里找不到 \(rootPath)），请重新调用 get_app_state",
                code: "STALE_REF",
                retry: "safe"
            )
        }
        walk(rootElement, path: rootPath, depth: 0)
    } else {
        for (position, window) in windows.enumerated() {
            walk(window, path: "\(indexedWindows[position].offset)", depth: 0)
        }
    }

    var focusedWindowRef: String?
    if let focused {
        for (position, window) in windows.enumerated() where sameElement(focused, window) {
            focusedWindowRef = prefix + "\(indexedWindows[position].offset)"
            break
        }
    }

    let snapshot = SnapshotFile(
        version: snapshotVersion,
        id: snapshotId,
        app: application.bundleIdentifier ?? "",
        pid: Int(application.processIdentifier),
        createdAt: Date().timeIntervalSince1970,
        elements: fingerprints
    )
    writeSnapshot(snapshot, directory: stateDir)

    return [
        "app": appInfo(application),
        "snapshotId": snapshotId,
        "windows": windowPayloads,
        "focusedWindowRef": focusedWindowRef ?? (windowPayloads.isEmpty ? NSNull() : windowPayloads[0]["ref"] as Any),
        "elements": elements,
        "elementCount": elements.count,
        "visitedCount": visited,
        "truncated": truncated,
        "resultBytes": resultBytes,
        "interactiveOnly": interactiveOnly,
        "skeleton": skeleton,
    ]
}

private func elementAt(_ app: AXUIElement, ref: String) -> AXUIElement? {
    if ref.isEmpty { return app }
    let tokens = ref.split(separator: ".", omittingEmptySubsequences: false)
    guard !tokens.isEmpty else { return nil }
    let parts = tokens.compactMap { Int($0) }
    guard parts.count == tokens.count else { return nil }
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

private struct ResolvedRef {
    let element: AXUIElement
    let ref: String
    let status: String
    let note: String?
}

private func candidateDistance(_ element: AXUIElement, expected: SnapshotElement) -> Double {
    guard let point = attributePoint(element, kAXPositionAttribute as String),
          let size = attributeSize(element, kAXSizeAttribute as String),
          let expectedX = expected.x, let expectedY = expected.y else { return 9_999 }
    let centerX = point.x + size.width / 2
    let centerY = point.y + size.height / 2
    let expectedCenterX = CGFloat(expectedX) + CGFloat(expected.w ?? 0) / 2
    let expectedCenterY = CGFloat(expectedY) + CGFloat(expected.h ?? 0) / 2
    return Double(hypot(centerX - expectedCenterX, centerY - expectedCenterY))
}

private func findMatchingElements(
    _ app: AXUIElement,
    expected: SnapshotElement,
    maxDepth: Int = 32,
    maxVisited: Int = 3_000,
    maxResults: Int = 20
) -> [(path: String, element: AXUIElement, distance: Double)] {
    var results: [(String, AXUIElement, Double)] = []
    var visited = 0
    func walk(_ element: AXUIElement, path: String, depth: Int) {
        if visited >= maxVisited || results.count >= maxResults { return }
        visited += 1
        if fingerprintMatches(element, expected: expected) {
            results.append((path, element, candidateDistance(element, expected: expected)))
        }
        guard depth < maxDepth else { return }
        for (index, child) in childElements(element).enumerated() {
            if visited >= maxVisited || results.count >= maxResults { return }
            walk(child, path: "\(path).\(index)", depth: depth + 1)
        }
    }
    for (index, window) in windowElements(app).enumerated() {
        walk(window, path: "\(index)", depth: 0)
    }
    return results
}

// root 参数只用来钻取，不执行动作；仍要确认 ref 属于当前应用，避免把别的应用的路径套进来。
private func resolveSnapshotPath(_ rawRef: String, stateDir: URL, pid: Int) throws -> String {
    let parsed = splitRef(rawRef)
    guard let snapshotId = parsed.snapshotId else { return parsed.path }
    guard let snapshot = loadSnapshot(id: snapshotId, directory: stateDir) else {
        throw HelperError(
            message: "快照 \(snapshotId) 已过期或不存在，请重新调用 get_app_state 获取新的 ref",
            code: "SNAPSHOT_EXPIRED",
            retry: "safe"
        )
    }
    guard snapshot.pid == pid else {
        throw HelperError(
            message: "ref 属于另一个应用或已重启的进程，请重新调用 get_app_state",
            code: "STALE_REF",
            retry: "safe"
        )
    }
    guard snapshot.elements[parsed.path] != nil else {
        throw HelperError(
            message: "ref \(rawRef) 不在本次快照中，请重新调用 get_app_state",
            code: "STALE_REF",
            retry: "safe"
        )
    }
    return parsed.path
}

// ref 带快照前缀时：先按位置解析，指纹不一致再全树找唯一匹配。
// 找不到报 STALE_REF，多于一个报 AMBIGUOUS_TARGET，绝不猜。
private func resolveElementRef(
    _ app: AXUIElement,
    rawRef: String,
    stateDir: URL,
    pid: Int
) throws -> ResolvedRef {
    let parsed = splitRef(rawRef)
    guard let snapshotId = parsed.snapshotId else {
        guard let element = elementAt(app, ref: parsed.path) else {
            throw HelperError(
                message: "元素 ref 已失效，请重新调用 get_app_state",
                code: "STALE_REF",
                retry: "safe"
            )
        }
        return ResolvedRef(element: element, ref: rawRef, status: "unverified", note: "ref 没有快照前缀，按位置解析")
    }
    guard let snapshot = loadSnapshot(id: snapshotId, directory: stateDir) else {
        throw HelperError(
            message: "快照 \(snapshotId) 已过期或不存在，请重新调用 get_app_state 获取新的 ref",
            code: "SNAPSHOT_EXPIRED",
            retry: "safe"
        )
    }
    guard snapshot.pid == pid else {
        throw HelperError(
            message: "ref 属于另一个应用或已重启的进程，请重新调用 get_app_state",
            code: "STALE_REF",
            retry: "safe"
        )
    }
    guard let expected = snapshot.elements[parsed.path] else {
        throw HelperError(
            message: "ref \(rawRef) 不在本次快照中，请重新调用 get_app_state",
            code: "STALE_REF",
            retry: "safe"
        )
    }
    if let element = elementAt(app, ref: parsed.path), fingerprintMatches(element, expected: expected) {
        return ResolvedRef(element: element, ref: rawRef, status: "ok", note: nil)
    }
    let candidates = findMatchingElements(app, expected: expected)
    if candidates.isEmpty {
        throw HelperError(
            message: "元素 ref 已失效：界面结构和快照 \(snapshotId) 不一致，请重新调用 get_app_state",
            code: "STALE_REF",
            retry: "safe",
            details: ["snapshotId": snapshotId, "staleRef": rawRef]
        )
    }
    let sorted = candidates.sorted { $0.distance < $1.distance }
    let best = sorted[0]
    let secondGap = sorted.count > 1 ? sorted[1].distance - best.distance : 9_999
    if sorted.count == 1 || (best.distance <= 120 && secondGap >= 40) {
        return ResolvedRef(
            element: best.element,
            ref: "s\(snapshotId).\(best.path)",
            status: "healed",
            note: "ref 已按角色/名称/位置重新定位到 s\(snapshotId).\(best.path)"
        )
    }
    let preview = sorted.prefix(5).map { "s\(snapshotId).\($0.path)" }.joined(separator: ", ")
    throw HelperError(
        message: "元素 ref 有歧义：界面里有多个匹配项（\(preview)），请重新调用 get_app_state 后再操作",
        code: "AMBIGUOUS_TARGET",
        retry: "safe",
        details: ["snapshotId": snapshotId, "staleRef": rawRef, "candidates": sorted.prefix(5).map { "s\(snapshotId).\($0.path)" }]
    )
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

// 前台模式必须确认应用真的到了最前面。macOS 14 起后台进程的 activate 可能被系统忽略，
// 这时再发全局键盘/鼠标事件会落到用户当前的应用上（打字可能打进别的窗口），必须直接取消。
private func isFrontmost(_ application: NSRunningApplication) -> Bool {
    if application.isActive { return true }
    return NSWorkspace.shared.frontmostApplication?.processIdentifier == application.processIdentifier
}

@discardableResult
private func activate(_ application: NSRunningApplication) -> Bool {
    if isFrontmost(application) { return true }
    application.activate(options: [.activateIgnoringOtherApps])
    for _ in 0..<8 {
        usleep(100_000)
        if isFrontmost(application) { return true }
    }
    return isFrontmost(application)
}

private func requireActivation(_ application: NSRunningApplication) throws {
    guard activate(application), isFrontmost(application) else {
        let name = application.localizedName ?? application.bundleIdentifier ?? "目标应用"
        throw HelperError(
            message: "无法把「\(name)」切到前台，已取消全局输入，避免点到或输入到别的窗口。可改用 ref 走后台 AX 动作",
            code: "ACTIVATION_FAILED",
            retry: "safe"
        )
    }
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

// 同一套事件既能投递到全局 HID（前台，会移动真实指针），也能投递给指定进程（后台，不抢焦点）。
private func postMouseClick(at point: CGPoint, button: MouseButtonKind = .left, clickCount: Int = 1, pid: pid_t? = nil) {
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
            if let pid { down.postToPid(pid) } else { down.post(tap: .cghidEventTap) }
        }
        usleep(35_000)
        if let up = CGEvent(mouseEventSource: nil, mouseType: upType, mouseCursorPosition: point, mouseButton: cgButton) {
            up.setIntegerValueField(.mouseEventClickState, value: Int64(click))
            if let pid { up.postToPid(pid) } else { up.post(tap: .cghidEventTap) }
        }
        usleep(45_000)
    }
}

// 后台（headless）是默认模式：只走 AX 动作和按 pid 投递的键盘/滚轮事件，
// 不激活应用、不移动真实指针。鼠标按下在 macOS 上会先触发“激活窗口”，
// 后台投递到未激活进程基本不生效，所以没有 AX 动作时明确要求前台，而不是假装成功。
private func foregroundRequested(_ args: [String: Any]) -> Bool {
    boolArg(args, "foreground", default: false)
}

private func needsForeground(_ what: String) -> HelperError {
    HelperError(
        message: "「\(what)」需要模拟真实鼠标：该元素没有可用的 AX 动作，后台点击不会生效。本次已取消，没有移动鼠标，也没有抢焦点。如果确实要操作，请先征得用户同意，再由调用方带 foreground:true 重试（会短暂激活目标应用并移动鼠标）",
        code: "NEEDS_FOREGROUND",
        retry: "safe"
    )
}

private func clickElement(_ element: AXUIElement, application: NSRunningApplication, args: [String: Any]) throws -> [String: Any] {
    let button = mouseButton(stringArg(args, "button"))
    let clickCount = intArg(args, "clickCount", default: 1)
    if button == .left && clickCount == 1 {
        for action in [kAXPressAction as String, kAXConfirmAction as String] {
            if actionNames(element).contains(action) {
                let result = AXUIElementPerformAction(element, action as CFString)
                if result == .success {
                    return ["ok": true, "mode": "ax", "action": action, "foreground": false]
                }
            }
        }
    }
    guard foregroundRequested(args) else {
        throw needsForeground("click")
    }
    guard let point = elementCenter(element) else {
        throw HelperError(message: "元素没有可点击的位置，请使用坐标点击")
    }
    try requireActivation(application)
    postMouseClick(at: point, button: button, clickCount: clickCount)
    return ["ok": true, "mode": "cgEvent", "x": Int(point.x.rounded()), "y": Int(point.y.rounded()), "foreground": true]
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

private func postUnicodeChunk(_ chunk: [UInt16], flags: CGEventFlags, pid: pid_t? = nil) {
    if let down = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true) {
        down.flags = flags
        chunk.withUnsafeBufferPointer { buffer in
            down.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: buffer.baseAddress!)
        }
        if let pid { down.postToPid(pid) } else { down.post(tap: .cghidEventTap) }
    }
    if let up = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false) {
        up.flags = flags
        chunk.withUnsafeBufferPointer { buffer in
            up.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: buffer.baseAddress!)
        }
        if let pid { up.postToPid(pid) } else { up.post(tap: .cghidEventTap) }
    }
    usleep(15_000)
}

private func postUnicode(_ text: String, flags: CGEventFlags = [], pid: pid_t? = nil) {
    // CGEvent 单次最多 20 个 UTF-16 单元；按 Character 累加，避免从 emoji 的代理对中间截断。
    var chunk: [UInt16] = []
    for character in text {
        let units = Array(String(character).utf16)
        if !chunk.isEmpty && chunk.count + units.count > 20 {
            postUnicodeChunk(chunk, flags: flags, pid: pid)
            chunk = []
        }
        chunk.append(contentsOf: units)
    }
    if !chunk.isEmpty { postUnicodeChunk(chunk, flags: flags, pid: pid) }
}

private func postKey(_ spec: String, pid: pid_t? = nil) throws -> [String: Any] {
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
            if let pid { down.postToPid(pid) } else { down.post(tap: .cghidEventTap) }
        }
        if let up = CGEvent(keyboardEventSource: nil, virtualKey: keyCode, keyDown: false) {
            up.flags = flags
            if let pid { up.postToPid(pid) } else { up.post(tap: .cghidEventTap) }
        }
        return ["ok": true, "mode": "keyCode", "key": keyToken]
    }
    guard keyToken.count == 1 else {
        throw HelperError(message: "不支持的按键「\(keyToken)」")
    }
    postUnicode(keyToken, flags: flags, pid: pid)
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

private func elementState(_ element: AXUIElement) -> [String: Any] {
    var state: [String: Any] = ["role": role(element)]
    let secure = isSecureField(element)
    if !secure, let value = attributeString(element, kAXValueAttribute as String), !value.isEmpty {
        state["value"] = String(value.prefix(300))
    }
    if secure { state["secure"] = true }
    let name = elementName(element)
    if !name.isEmpty { state["name"] = String(name.prefix(300)) }
    if let focused = attributeBool(element, kAXFocusedAttribute as String) { state["focused"] = focused }
    if let selected = attributeBool(element, kAXSelectedAttribute as String) { state["selected"] = selected }
    if let enabled = attributeBool(element, kAXEnabledAttribute as String) { state["enabled"] = enabled }
    if let expanded = attributeBool(element, "AXExpanded") { state["expanded"] = expanded }
    return state
}

private func applyDisposition(
    _ payload: [String: Any],
    resolved: ResolvedRef?,
    before: [String: Any]?,
    after: [String: Any]?
) -> [String: Any] {
    var result = payload
    if let resolved {
        result["ref"] = resolved.ref
        result["refStatus"] = resolved.status
        if let note = resolved.note { result["refNote"] = note }
    }
    var changed = false
    if let before, let after {
        changed = !(before as NSDictionary).isEqual(after)
    }
    result["disposition"] = [
        // 动作已经发出，重试可能产生第二次副作用；让调用方先重新读取界面确认。
        "retry": "unsafe",
        "verified": changed ? "changed" : "unknown",
        "postState": after ?? [:],
    ]
    return result
}

private func runAction(_ args: [String: Any]) throws -> [String: Any] {
    guard let action = stringArg(args, "action") else {
        throw HelperError(message: "缺少 action")
    }
    let application = try resolveApplication(stringArg(args, "app"))
    let app = preparedApp(for: application)
    let stateDir = snapshotDirectory(args)
    let pid = Int(application.processIdentifier)

    switch action {
    case "click":
        if let ref = stringArg(args, "ref") {
            let resolved = try resolveElementRef(app, rawRef: ref, stateDir: stateDir, pid: pid)
            let before = elementState(resolved.element)
            var result = try clickElement(resolved.element, application: application, args: args)
            usleep(120_000)
            let after = elementState(resolved.element)
            result = applyDisposition(result, resolved: resolved, before: before, after: after)
            return result
        }
        guard let x = doubleArg(args, "x"), let y = doubleArg(args, "y") else {
            throw HelperError(message: "click 需要 ref，或 x/y 坐标")
        }
        guard foregroundRequested(args) else {
            throw needsForeground("坐标 click")
        }
        try requireActivation(application)
        postMouseClick(
            at: CGPoint(x: x, y: y),
            button: mouseButton(stringArg(args, "button")),
            clickCount: intArg(args, "clickCount", default: 1)
        )
        return ["ok": true, "mode": "cgEvent", "x": Int(x.rounded()), "y": Int(y.rounded()), "foreground": true, "disposition": ["retry": "unsafe", "verified": "unknown"]]

    case "drag":
        guard let fromX = doubleArg(args, "fromX"), let fromY = doubleArg(args, "fromY"),
              let toX = doubleArg(args, "toX"), let toY = doubleArg(args, "toY") else {
            throw HelperError(message: "drag 需要 fromX/fromY/toX/toY 坐标")
        }
        guard foregroundRequested(args) else {
            throw needsForeground("drag")
        }
        try requireActivation(application)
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
        return ["ok": true, "mode": "cgEvent", "from": ["x": Int(fromX), "y": Int(fromY)], "to": ["x": Int(toX), "y": Int(toY)], "foreground": true]

    case "type_text":
        let text = stringArg(args, "text") ?? ""
        guard !text.isEmpty else { throw HelperError(message: "text 不能为空") }
        guard text.count <= maxTextLength else { throw HelperError(message: "text 过长（上限 \(maxTextLength) 字符）") }
        var resolved: ResolvedRef?
        var target: AXUIElement?
        if let ref = stringArg(args, "ref") {
            resolved = try resolveElementRef(app, rawRef: ref, stateDir: stateDir, pid: pid)
            let element = resolved!.element
            target = element
            guard !isSecureField(element) else {
                throw HelperError(message: "密码或安全输入框禁止由 Agent 输入")
            }
            let before = elementState(element)
            let currentRole = role(element)
            let editableRoles = [kAXTextFieldRole as String, kAXTextAreaRole as String, kAXComboBoxRole as String, "AXSearchField"]
            if editableRoles.contains(currentRole),
               AXUIElementSetAttributeValue(element, kAXValueAttribute as CFString, text as CFTypeRef) == .success {
                usleep(80_000)
                let after = elementState(element)
                return applyDisposition(["ok": true, "mode": "ax", "length": text.count, "foreground": false], resolved: resolved, before: before, after: after)
            }
            // 不激活应用，只把 AX 焦点放到目标元素；随后键盘事件直接投递给该进程。
            _ = AXUIElementSetAttributeValue(element, kAXFocusedAttribute as CFString, kCFBooleanTrue)
            usleep(60_000)
            if !foregroundRequested(args), attributeBool(element, kAXFocusedAttribute as String) != true {
                throw HelperError(message: "无法在后台把焦点放到目标输入框。若可以接受激活目标应用，请传 foreground:true 重试", code: "NEEDS_FOREGROUND", retry: "safe")
            }
        }
        if let focused = focusedElement(app), isSecureField(focused) {
            throw HelperError(message: "密码或安全输入框禁止由 Agent 输入")
        }
        let foreground = foregroundRequested(args)
        if foreground { try requireActivation(application) }
        let before = (target ?? focusedElement(app)).map(elementState)
        postUnicode(text, pid: foreground ? nil : application.processIdentifier)
        usleep(80_000)
        let after = (target ?? focusedElement(app)).map(elementState)
        return applyDisposition(["ok": true, "mode": "cgEvent", "length": text.count, "foreground": foreground], resolved: resolved, before: before, after: after)

    case "press_key":
        guard let key = stringArg(args, "key") else { throw HelperError(message: "key 不能为空") }
        let foreground = foregroundRequested(args)
        if foreground { try requireActivation(application) }
        var result = try postKey(key, pid: foreground ? nil : application.processIdentifier)
        result["foreground"] = foreground
        result["delivery"] = foreground ? "global" : "pid"
        result["disposition"] = ["retry": "unsafe", "verified": "unknown"]
        return result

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
        var resolved: ResolvedRef?
        if let ref = stringArg(args, "ref") {
            resolved = try resolveElementRef(app, rawRef: ref, stateDir: stateDir, pid: pid)
            guard let center = elementCenter(resolved!.element) else {
                throw HelperError(message: "元素没有可滚动的位置，请改用坐标或先在界面上定位它")
            }
            point = center
        }
        // 滚轮事件按位置命中窗口，后台也能投递给未激活的应用，不需要抢焦点。
        let foreground = foregroundRequested(args)
        if foreground { try requireActivation(application) }
        if let event = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2, wheel1: deltaY, wheel2: deltaX, wheel3: 0) {
            event.location = point
            if foreground { event.post(tap: .cghidEventTap) } else { event.postToPid(application.processIdentifier) }
        }
        var payload: [String: Any] = ["ok": true, "direction": direction, "amount": amount, "foreground": foreground]
        if let resolved {
            payload["ref"] = resolved.ref
            payload["refStatus"] = resolved.status
            if let note = resolved.note { payload["refNote"] = note }
        }
        payload["disposition"] = ["retry": "unsafe", "verified": "unknown"]
        return payload

    case "set_value":
        let ref = try requireRef(args)
        let resolved = try resolveElementRef(app, rawRef: ref, stateDir: stateDir, pid: pid)
        let element = resolved.element
        guard !isSecureField(element) else {
            throw HelperError(message: "密码或安全输入框禁止由 Agent 写入")
        }
        guard let value = args["value"] as? String else { throw HelperError(message: "value 必须是字符串") }
        let before = elementState(element)
        let result = AXUIElementSetAttributeValue(element, kAXValueAttribute as CFString, value as CFTypeRef)
        guard result == .success else {
            throw HelperError(message: "设置 value 失败（AXError \(result.rawValue)）。可尝试 click 后 type_text")
        }
        usleep(80_000)
        let after = elementState(element)
        return applyDisposition(["ok": true, "mode": "ax", "length": value.count], resolved: resolved, before: before, after: after)

    case "perform_secondary_action":
        let ref = try requireRef(args)
        let resolved = try resolveElementRef(app, rawRef: ref, stateDir: stateDir, pid: pid)
        let element = resolved.element
        let available = actionNames(element)
        let requested = stringArg(args, "secondaryAction") ?? stringArg(args, "name")
        guard let requested else {
            throw HelperError(message: available.isEmpty ? "该元素没有可用动作" : "请指定 action，可选：\(available.joined(separator: ", "))")
        }
        guard available.contains(requested) else {
            throw HelperError(message: "元素不支持动作「\(requested)」，可选：\(available.joined(separator: ", "))")
        }
        let before = elementState(element)
        let result = AXUIElementPerformAction(element, requested as CFString)
        guard result == .success else {
            throw HelperError(message: "执行动作失败（AXError \(result.rawValue)）")
        }
        usleep(80_000)
        let after = elementState(element)
        return applyDisposition(["ok": true, "mode": "ax", "action": requested], resolved: resolved, before: before, after: after)

    default:
        throw HelperError(message: "未知动作「\(action)」")
    }
}

private func lowercase(_ value: String?) -> String {
    (value ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
}

private func itemMatches(
    _ item: [String: Any],
    roleFilter: String,
    nameFilter: String,
    valueFilter: String
) -> Bool {
    if !roleFilter.isEmpty {
        let itemRole = String(describing: item["role"] ?? "").lowercased()
        if !itemRole.contains(roleFilter) { return false }
    }
    if !nameFilter.isEmpty {
        let haystack = ["title", "description", "identifier", "placeholder", "value"]
            .compactMap { item[$0] as? String }
            .joined(separator: " ")
            .lowercased()
        if !haystack.contains(nameFilter) { return false }
    }
    if !valueFilter.isEmpty {
        let value = String(describing: item["value"] ?? "").lowercased()
        if !value.contains(valueFilter) { return false }
    }
    return true
}

private func findElements(_ args: [String: Any]) throws -> [String: Any] {
    guard AXIsProcessTrusted() else {
        throw HelperError(message: "没有辅助功能权限。请到「系统设置 → 隐私与安全性 → 辅助功能」勾选 msg-agent（开发版为 Electron 或 computer-use-helper）后重试")
    }
    let application = try resolveApplication(stringArg(args, "app"))
    let maxDepth = max(1, min(intArg(args, "maxDepth", default: 20), 40))
    let maxElements = max(50, min(intArg(args, "maxElements", default: 2_000), 5_000))
    let windowId = intArg(args, "windowId", default: 0)
    let limit = max(1, min(intArg(args, "maxResults", default: 30), 100))
    let stateDir = snapshotDirectory(args)
    let rootPath = try stringArg(args, "root").map {
        try resolveSnapshotPath($0, stateDir: stateDir, pid: Int(application.processIdentifier))
    }
    let roleFilter = lowercase(stringArg(args, "role"))
    let nameFilter = lowercase(stringArg(args, "name") ?? stringArg(args, "query"))
    let valueFilter = lowercase(stringArg(args, "value"))
    guard !roleFilter.isEmpty || !nameFilter.isEmpty || !valueFilter.isEmpty else {
        throw HelperError(message: "find_elements 至少提供 role、name、value 之一")
    }
    var payload = try buildTree(
        application: application,
        maxDepth: maxDepth,
        maxElements: maxElements,
        windowId: windowId,
        rootPath: rootPath,
        stateDir: stateDir,
        interactiveOnly: false,
        skeleton: false,
        // 定位必须走完整棵树，不能被返回预算截断；结果最后只保留命中的前 N 条。
        maxResultBytes: 8_000_000
    )
    let all = payload["elements"] as? [[String: Any]] ?? []
    let matches = all.filter { itemMatches($0, roleFilter: roleFilter, nameFilter: nameFilter, valueFilter: valueFilter) }
    payload["elements"] = Array(matches.prefix(limit))
    payload["elementCount"] = min(matches.count, limit)
    payload["matchCount"] = matches.count
    payload["filter"] = ["role": roleFilter, "name": nameFilter, "value": valueFilter]
    return payload
}

private func findFirstElement(
    _ app: AXUIElement,
    roleFilter: String,
    nameFilter: String,
    maxDepth: Int = 24,
    maxVisited: Int = 3_000
) -> AXUIElement? {
    var visited = 0
    func walk(_ element: AXUIElement, depth: Int) -> AXUIElement? {
        if visited >= maxVisited { return nil }
        visited += 1
        let item = ["role": role(element), "title": elementName(element)]
        if itemMatches(item, roleFilter: roleFilter, nameFilter: nameFilter, valueFilter: "") {
            return element
        }
        guard depth < maxDepth else { return nil }
        for child in childElements(element) {
            if let found = walk(child, depth: depth + 1) { return found }
        }
        return nil
    }
    for window in windowElements(app) {
        if let found = walk(window, depth: 0) { return found }
    }
    return nil
}

private func waitFor(_ args: [String: Any]) throws -> [String: Any] {
    let application = try resolveApplication(stringArg(args, "app"))
    let app = preparedApp(for: application)
    let stateDir = snapshotDirectory(args)
    let pid = Int(application.processIdentifier)
    let timeout = max(100, min(intArg(args, "timeoutMs", default: 5_000), 30_000))
    let interval = max(100, min(intArg(args, "intervalMs", default: 250), 2_000))
    let condition = lowercase(stringArg(args, "condition") ?? stringArg(args, "state") ?? "exists")
    let expectedValue = stringArg(args, "value") ?? ""
    let roleFilter = lowercase(stringArg(args, "role"))
    let nameFilter = lowercase(stringArg(args, "name"))
    let rawRef = stringArg(args, "ref")
    guard rawRef != nil || !roleFilter.isEmpty || !nameFilter.isEmpty else {
        throw HelperError(message: "wait_for 需要 ref，或 role/name 来定位元素")
    }
    if !["exists", "gone", "value", "title", "focused", "enabled"].contains(condition) {
        throw HelperError(message: "wait_for 不支持 condition「\(condition)」，可选：exists/gone/value/title/focused/enabled")
    }
    let startedAt = Date()
    var lastState: [String: Any] = [:]
    while true {
        var resolved: ResolvedRef?
        var element: AXUIElement?
        if let rawRef {
            do {
                resolved = try resolveElementRef(app, rawRef: rawRef, stateDir: stateDir, pid: pid)
                element = resolved?.element
            } catch let error as HelperError where error.code == "STALE_REF" || error.code == "AMBIGUOUS_TARGET" {
                element = nil
            }
        } else {
            element = findFirstElement(app, roleFilter: roleFilter, nameFilter: nameFilter)
        }
        var matched = false
        if let element {
            lastState = elementState(element)
            switch condition {
            case "exists":
                matched = true
            case "gone":
                matched = false
            case "value":
                matched = !isSecureField(element)
                    && (attributeString(element, kAXValueAttribute as String) ?? "") == expectedValue
            case "title":
                matched = elementName(element).contains(expectedValue)
            case "focused":
                matched = attributeBool(element, kAXFocusedAttribute as String) == true
            case "enabled":
                matched = attributeBool(element, kAXEnabledAttribute as String) == true
            default:
                matched = false
            }
        } else if condition == "gone" {
            matched = true
        }
        if matched {
            var payload: [String: Any] = [
                "ok": true,
                "matched": true,
                "condition": condition,
                "elapsedMs": Int(Date().timeIntervalSince(startedAt) * 1000),
                "element": lastState,
            ]
            if let resolved {
                payload["ref"] = resolved.ref
                payload["refStatus"] = resolved.status
                if let note = resolved.note { payload["refNote"] = note }
            }
            return payload
        }
        if Date().timeIntervalSince(startedAt) * 1000 >= Double(timeout) { break }
        usleep(useconds_t(interval * 1000))
    }
    throw HelperError(
        message: "等待界面条件超时（\(timeout)ms，condition=\(condition)）。请重新调用 get_app_state 查看当前状态，不要盲目重试动作",
        code: "WAIT_TIMEOUT",
        retry: "safe",
        details: ["condition": condition, "lastState": lastState]
    )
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
        let maxDepth = max(1, min(intArg(args, "maxDepth", default: defaultMaxDepth), 40))
        let maxElements = max(20, min(intArg(args, "maxElements", default: defaultMaxElements), 2000))
        let maxResultBytes = max(8_000, min(intArg(args, "maxBytes", default: defaultMaxResultBytes), 512_000))
        let requestedWindow = intArg(args, "windowId", default: 0)
        let stateDir = snapshotDirectory(args)
        let rootPath = try stringArg(args, "root").map {
            try resolveSnapshotPath($0, stateDir: stateDir, pid: Int(application.processIdentifier))
        }
        var payload = try buildTree(
            application: application,
            maxDepth: maxDepth,
            maxElements: maxElements,
            windowId: requestedWindow,
            rootPath: rootPath,
            stateDir: stateDir,
            interactiveOnly: boolArg(args, "interactive"),
            skeleton: boolArg(args, "skeleton"),
            maxResultBytes: maxResultBytes
        )
        if payload["truncated"] as? Bool == true || (payload["elementCount"] as? Int ?? 0) > 250 {
            payload["hint"] = "结果较大或已截断：下次用 skeleton:true 看结构、interactive:true 只看可操作元素，或用 find_elements 按 role/name 定位；也可以传 root 从某个 ref 往下钻"
        }
        payload["ok"] = true
        emit(payload)
    case "find-elements":
        var payload = try findElements(args)
        payload["ok"] = true
        emit(payload)
    case "wait":
        var payload = try waitFor(args)
        payload["ok"] = true
        emit(payload)
    case "screenshot":
        var payload = try captureScreenshot(args: args)
        payload["ok"] = true
        emit(payload)
    case "action":
        let focusBefore = frontmostSnapshot()
        actionFocusBefore = focusBefore
        var payload = try runAction(args)
        payload["focus"] = focusPayload(before: focusBefore, requested: boolArg(args, "foreground", default: false))
        payload["ok"] = true
        emit(payload)
    default:
        throw HelperError(message: "未知命令「\(command)」")
    }
} catch let helperError as HelperError {
    var details = helperError.details ?? [:]
    if let focusBefore = actionFocusBefore {
        details["focus"] = focusPayload(before: focusBefore, requested: boolArg(arguments(), "foreground", default: false))
    }
    fail(helperError.message, code: helperError.code, retry: helperError.retry, details: details.isEmpty ? nil : details)
} catch {
    fail(error.localizedDescription)
}
