import ApplicationServices
import Cocoa

// One passive event tap on one application. Never inspect AXValue, clipboard
// contents, event characters, window titles or other applications' UI trees.
typealias Message = [String: Any]
func emit(_ message: Message) {
  guard let data = try? JSONSerialization.data(withJSONObject: message) else { return }
  FileHandle.standardOutput.write(data + Data([10]))
}
func fail(_ message: String) -> Never {
  emit(["kind": "error", "message": message])
  exit(1)
}
func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
  var result: CFTypeRef?
  guard AXUIElementCopyAttributeValue(element, name as CFString, &result) == .success else {
    return nil
  }
  return result
}
func element(_ obj: CFTypeRef?) -> AXUIElement? {
  guard let obj, CFGetTypeID(obj) == AXUIElementGetTypeID() else { return nil }
  return (obj as! AXUIElement)
}
func string(_ node: AXUIElement, _ key: String) -> String? {
  guard let text = attribute(node, key) as? String, !text.isEmpty, text.utf16.count <= 256,
    text.rangeOfCharacter(from: .controlCharacters) == nil
  else { return nil }
  return text
}
func secure(_ node: AXUIElement) -> Bool {
  let subrole = string(node, "AXSubrole") ?? ""
  return subrole.contains("Secure") || subrole.contains("Password")
    || (attribute(node, "AXProtectedContent") as? Bool == true)
}
struct WindowRegion {
  let window: AXUIElement
  let bounds: CGRect
  init?(_ hit: AXUIElement, _ p: CGPoint) {
    guard
      let window = string(hit, "AXRole") == "AXWindow" ? hit : element(attribute(hit, "AXWindow")),
      let pos = attribute(window, "AXPosition"), CFGetTypeID(pos) == AXValueGetTypeID(),
      let size = attribute(window, "AXSize"), CFGetTypeID(size) == AXValueGetTypeID()
    else { return nil }
    var origin = CGPoint.zero
    var dimensions = CGSize.zero
    guard AXValueGetValue(pos as! AXValue, .cgPoint, &origin),
      AXValueGetValue(size as! AXValue, .cgSize, &dimensions),
      (1...32767).contains(dimensions.width), (1...32767).contains(dimensions.height),
      dimensions.width.rounded() == dimensions.width,
      dimensions.height.rounded() == dimensions.height
    else { return nil }
    self.window = window
    bounds = CGRect(origin: origin, size: dimensions)
    guard bounds.contains(p) else { return nil }
  }
  func local(_ p: CGPoint) -> [String: Int] {
    ["x": Int(p.x - bounds.minX), "y": Int(p.y - bounds.minY)]
  }
  func point(_ p: CGPoint) -> Message {
    var result: Message = local(p)
    result["by"] = "point"
    result["width"] = Int(bounds.width)
    result["height"] = Int(bounds.height)
    return result
  }
}

// A bounded polyline preserves bends. A route that leaves the original window
// is never clipped or replayed as a shorter click.
struct Gesture {
  let selected: Message?
  let region: WindowRegion?
  let start: CGPoint
  var path: [CGPoint] = []
  mutating func append(_ p: CGPoint) -> Bool {
    guard let region, region.bounds.contains(p) else { return false }
    let last = path.last ?? start
    if hypot(last.x - p.x, last.y - p.y) >= 2 {
      path.append(p)
      // Leave space for mouse-down and mouse-up. Prefer dropping a sample
      // on a straight segment over losing a bend early in a long gesture.
      if path.count > 62 {
        var best = 0
        var cost = CGFloat.infinity
        for i in 0..<(path.count - 1) {
          let a = i == 0 ? start : path[i - 1]
          let b = path[i]
          let c = path[i + 1]
          let distance =
            hypot(a.x - b.x, a.y - b.y) + hypot(b.x - c.x, b.y - c.y)
            - hypot(a.x - c.x, a.y - c.y)
          if distance < cost {
            best = i
            cost = distance
          }
        }
        path.remove(at: best)
      }
    }
    return true
  }
  func drag(to p: CGPoint, in end: WindowRegion) -> Message? {
    guard let region, !path.isEmpty, CFEqual(region.window, end.window), region.bounds == end.bounds
    else { return nil }
    var points = ([start] + path).map(region.local)
    if points.last != region.local(p) { points.append(region.local(p)) }
    guard points.contains(where: { $0 != points.first }) else { return nil }
    return [
      "kind": "drag", "width": Int(region.bounds.width), "height": Int(region.bounds.height),
      "path": points,
    ]
  }
}
let roles = [
  "AXButton": "button", "AXPopUpButton": "button", "AXCheckBox": "checkbox", "AXLink": "link",
  "AXTextField": "textbox", "AXTextArea": "textbox", "AXRadioButton": "radio",
  "AXMenuItem": "menuitem", "AXComboBox": "combobox",
]
func target(_ hit: AXUIElement, _ p: CGPoint, _ region: WindowRegion?) -> Message? {
  var current: AXUIElement? = hit
  for _ in 0..<8 {
    guard let node = current, let role = string(node, "AXRole") else { break }
    if secure(node) || role == "AXMenuBar"
      || (role == "AXMenuItem" && attribute(node, "AXWindow") == nil)
    {
      return nil
    }
    if let kind = roles[role] {
      if let id = string(node, "AXIdentifier"), !id.contains(";value:"),
        !id.trimmingCharacters(in: .whitespaces).isEmpty
      {
        return ["by": "id", "label": id, "role": kind]
      }
      // Editable controls can mirror their contents in AXTitle.
      let title = kind == "textbox" || kind == "combobox" ? nil : string(node, "AXTitle")
      if let name = title ?? string(node, "AXDescription") {
        return ["by": kind, "label": name]
      }
      break
    }
    if role == "AXWindow" { break }
    current = element(attribute(node, "AXParent"))
  }
  return region?.point(p)
}

// In an automated demo the CUA driver can send events to this exact PID
// without making it frontmost. The interactive recorder stays foreground-only.
let directed = CommandLine.arguments.count == 3 && CommandLine.arguments[2] == "--app-directed"

final class Recorder: NSObject {
  let app: NSRunningApplication
  let ax: AXUIElement
  let panel = NSPanel(
    contentRect: NSRect(x: 0, y: 0, width: 338, height: 48),
    styleMask: [.nonactivatingPanel, .titled, .fullSizeContentView], backing: .buffered,
    defer: false)
  let status = NSTextField(labelWithString: "")
  var paused = false
  var count = 0
  var last = ""
  var lastTime: UInt64 = 0
  var down: Gesture?
  var tap: CFMachPort?
  var observer: AXObserver?
  var editing: AXUIElement?
  // CUA can set an editable element directly without generating keystrokes.
  // Observe changes only on a clicked, non-secure field. Never read its value.
  func watchEdit(_ field: AXUIElement?) {
    guard let observer else { return }
    if let editing {
      AXObserverRemoveNotification(observer, editing, kAXValueChangedNotification as CFString)
    }
    editing = nil
    guard let field, !secure(field), roles[string(field, "AXRole") ?? ""] == "textbox" else {
      return
    }
    if AXObserverAddNotification(
      observer, field, kAXValueChangedNotification as CFString,
      Unmanaged.passUnretained(self).toOpaque()) == .success
    {
      editing = field
    }
  }
  init(_ app: NSRunningApplication) {
    self.app = app
    ax = AXUIElementCreateApplication(app.processIdentifier)
    super.init()
    AXUIElementSetMessagingTimeout(ax, 0.12)
    // Chromium otherwise exposes just the outer window to hit testing.
    AXUIElementSetAttributeValue(ax, "AXManualAccessibility" as CFString, kCFBooleanTrue)
  }
  func refresh() {
    let active = (app.isActive || directed) && !paused
    status.stringValue = "\(active ? "●" : "Ⅱ") \(app.localizedName ?? "App") · \(count)"
    status.textColor = active ? .systemRed : .secondaryLabelColor
  }
  @objc func toggle(_ sender: NSButton) {
    watchEdit(nil)
    paused.toggle()
    sender.title = paused ? "Resume" : "Pause"
    last = ""
    down = nil
    refresh()
    emit(["kind": paused ? "paused" : "recording"])
  }
  @objc func stop() {
    if let tap { CFMachPortInvalidate(tap) }
    emit(["kind": "stopped"])
    exit(0)
  }
  func add(_ step: Message, group: String = "", time: UInt64 = 0) {
    defer {
      last = group
      lastTime = time
    }
    if !group.isEmpty && group == last
      && (group == "input" || group == "gap" || time &- lastTime < 250_000_000)
    {
      return
    }
    emit(["kind": "step", "step": step])
    count += 1
    refresh()
    if count >= 200 { fail("Reached the 200 step limit. Review the recording before continuing.") }
  }
  func gap() { add(["kind": "gap"], group: "gap") }
  func hit(_ p: CGPoint) -> AXUIElement? {
    var node: AXUIElement?
    var owner: pid_t = 0
    guard AXUIElementCopyElementAtPosition(ax, Float(p.x), Float(p.y), &node) == .success,
      let node, AXUIElementGetPid(node, &owner) == .success, owner == app.processIdentifier,
      !secure(node)
    else { return nil }
    return node
  }
  func handle(_ type: CGEventType, _ event: CGEvent) {
    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
      fail("macOS interrupted the recording. Review the steps captured so far.")
    }
    guard !paused, app.isActive || directed else {
      if !paused, down != nil { gap() }
      down = nil
      last = ""
      return
    }
    let p = event.location
    let plain = event.flags.intersection([.maskCommand, .maskShift, .maskAlternate, .maskControl])
      .isEmpty
    switch type {
    case .leftMouseDown:
      watchEdit(nil)
      down = nil
      guard plain, let node = hit(p) else { return }
      let region = WindowRegion(node, p)
      watchEdit(node)
      down = Gesture(selected: target(node, p, region), region: region, start: p)
    case .leftMouseDragged:
      if !plain || down?.append(p) != true { down = nil }
    case .leftMouseUp:
      defer { down = nil }
      guard plain, let down, let selected = down.selected else {
        gap()
        return
      }
      let moved = { (q: CGPoint) in hypot(down.start.x - q.x, down.start.y - q.y) >= 6 }
      if moved(p) || down.path.contains(where: moved) {
        watchEdit(nil)
        guard let node = hit(p), let end = WindowRegion(node, p),
          target(node, p, end) != nil, let drag = down.drag(to: p, in: end)
        else {
          gap()
          return
        }
        add(drag)
      } else {
        add(["kind": "click", "target": selected])
      }
    case .scrollWheel:
      let y = event.getIntegerValueField(.scrollWheelEventPointDeltaAxis1)
      let x = event.getIntegerValueField(.scrollWheelEventPointDeltaAxis2)
      guard x != 0 || y != 0 else { return }
      let dir = abs(x) > abs(y) ? (x > 0 ? "left" : "right") : (y > 0 ? "up" : "down")
      add(["kind": "scroll", "direction": dir], group: dir, time: event.timestamp)
    case .keyDown:
      guard let focus = element(attribute(ax, "AXFocusedUIElement")), !secure(focus) else {
        gap()
        return
      }
      let key = event.getIntegerValueField(.keyboardEventKeycode)
      let modifiers = event.flags.intersection([
        .maskCommand, .maskShift, .maskAlternate, .maskControl,
      ])
      let shortcuts: [CGEventFlags.RawValue: [Int64: String]] = [
        CGEventFlags.maskCommand.rawValue: [
          0: "Meta+a", 3: "Meta+f", 40: "Meta+k", 43: "Meta+,", 36: "Meta+Enter",
        ],
        CGEventFlags.maskShift.rawValue: [48: "Shift+Tab", 36: "Shift+Enter"],
        CGEventFlags.maskCommand.union(.maskShift).rawValue: [35: "Meta+Shift+p"],
      ]
      if let name = shortcuts[modifiers.rawValue]?[key] {
        if name != "Meta+a" { watchEdit(nil) }
        add(["kind": "press", "key": name])
        return
      }
      if key == 49 && modifiers.isEmpty && roles[string(focus, "AXRole") ?? ""] != "textbox" {
        add(["kind": "press", "key": "Space"])
        return
      }
      let keys: [Int64: String] = [
        36: "Enter", 76: "Enter", 48: "Tab", 53: "Escape", 123: "ArrowLeft", 124: "ArrowRight",
        125: "ArrowDown", 126: "ArrowUp",
      ]
      if modifiers.isEmpty, let name = keys[key] {
        if name == "Enter" || name == "Escape" || name == "Tab" { watchEdit(nil) }
        add(["kind": "press", "key": name])
        return
      }
      if roles[string(focus, "AXRole") ?? ""] == "textbox",
        modifiers.isSubset(of: [.maskShift, .maskAlternate])
          || (modifiers == [.maskCommand] && key == 9)
      {
        add(["kind": "input", "text": ""], group: "input")
      } else {
        gap()
      }
    default: gap()
    }
  }
  func run() {
    if AXObserverCreate(
      app.processIdentifier,
      { _, field, _, context in
        guard let context else { return }
        let recorder = Unmanaged<Recorder>.fromOpaque(context).takeUnretainedValue()
        guard let editing = recorder.editing, CFEqual(editing, field), !recorder.paused,
          recorder.app.isActive || directed, !secure(field)
        else { return }
        recorder.add(["kind": "input", "text": ""], group: "input")
      }, &observer) == .success, let observer
    {
      CFRunLoopAddSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(observer), .commonModes)
    }
    let types: [CGEventType] = [
      .leftMouseDown, .leftMouseDragged, .leftMouseUp, .rightMouseDown, .scrollWheel, .keyDown,
    ]
    let mask = types.reduce(CGEventMask(0)) { $0 | (1 << $1.rawValue) }
    tap = CGEvent.tapCreateForPid(
      pid: app.processIdentifier, place: .tailAppendEventTap, options: .listenOnly,
      eventsOfInterest: mask,
      callback: { _, type, event, info in
        Unmanaged<Recorder>.fromOpaque(info!).takeUnretainedValue().handle(type, event)
        return Unmanaged.passUnretained(event)
      }, userInfo: Unmanaged.passUnretained(self).toOpaque())
    guard let tap else {
      fail(
        "Allow Input Monitoring and Accessibility for Relay in System Settings, then restart Relay."
      )
    }
    CFRunLoopAddSource(CFRunLoopGetMain(), CFMachPortCreateRunLoopSource(nil, tap, 0), .commonModes)
    panel.titleVisibility = .hidden
    panel.titlebarAppearsTransparent = true
    panel.isMovableByWindowBackground = true
    panel.level = .floating
    panel.hidesOnDeactivate = false
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
    status.lineBreakMode = .byTruncatingMiddle
    status.frame = NSRect(x: 14, y: 15, width: 157, height: 20)
    panel.contentView?.addSubview(status)
    for (i, button) in [
      NSButton(title: "Pause", target: self, action: #selector(toggle(_:))),
      NSButton(title: "Stop", target: self, action: #selector(stop)),
    ].enumerated() {
      button.frame = NSRect(x: 172 + i * 82, y: 8, width: 80, height: 32)
      panel.contentView?.addSubview(button)
    }
    if let area = NSScreen.main?.visibleFrame {
      panel.setFrameTopLeftPoint(NSPoint(x: area.midX - 169, y: area.maxY - 12))
    }
    panel.orderFrontRegardless()
    app.activate(options: [])
    refresh()
    var started: Message = ["kind": "recording"]
    if let frameworks = app.bundleURL?.appendingPathComponent("Contents/Frameworks"),
      [
        "Electron Framework.framework", "Chromium Framework.framework",
        "Google Chrome Framework.framework",
      ].contains(where: {
        FileManager.default.fileExists(atPath: frameworks.appendingPathComponent($0).path)
      })
    {
      started["chromium"] = true
    }
    emit(started)
    Timer.scheduledTimer(withTimeInterval: 0.4, repeats: true) { _ in
      if self.app.isTerminated || getppid() == 1 { self.stop() }
      self.refresh()
    }
    Timer.scheduledTimer(withTimeInterval: 600, repeats: false) { _ in self.stop() }
  }
}

let application = NSApplication.shared
application.setActivationPolicy(.accessory)
guard CommandLine.arguments.count == 2 || directed else { fail("Choose a Mac app to record.") }
guard AXIsProcessTrusted() else {
  fail("Enable Accessibility for Relay in System Settings, then restart Relay.")
}
let name = CommandLine.arguments[1]
let workspace = NSWorkspace.shared
guard
  let url = name.hasPrefix("/")
    ? URL(fileURLWithPath: name) : workspace.urlForApplication(withBundleIdentifier: name),
  let bundle = Bundle(url: url), bundle.bundleIdentifier != nil
else { fail("Could not find the selected application.") }
var recorder: Recorder?
func begin(_ app: NSRunningApplication?) {
  guard let app, app.bundleURL?.resolvingSymlinksInPath() == url.resolvingSymlinksInPath() else {
    fail("Could not open the selected Mac app. Check its path and running copies.")
  }
  DispatchQueue.main.async {
    recorder = Recorder(app)
    recorder!.run()
  }
}
// Launch Services can return a different installation with the same bundle ID.
// Match the selected path before opening or attaching to any process.
let matches = workspace.runningApplications.filter {
  $0.bundleURL?.resolvingSymlinksInPath() == url.resolvingSymlinksInPath()
}
if matches.count > 1 {
  fail("Multiple copies are running from this path. Leave one open before recording.")
} else if let match = matches.first {
  begin(match)
} else {
  let config = NSWorkspace.OpenConfiguration()
  config.activates = true
  workspace.openApplication(at: url, configuration: config) { app, _ in begin(app) }
}
application.run()
