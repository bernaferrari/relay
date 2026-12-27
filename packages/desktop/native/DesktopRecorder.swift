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
func point(_ node: AXUIElement, _ p: CGPoint) -> Message? {
  guard let window = element(attribute(node, "AXWindow")),
    let value = attribute(window, "AXPosition"), CFGetTypeID(value) == AXValueGetTypeID()
  else { return nil }
  var origin = CGPoint.zero
  guard AXValueGetValue(value as! AXValue, .cgPoint, &origin) else { return nil }
  let x = Int(p.x - origin.x)
  let y = Int(p.y - origin.y)
  guard (0...32767).contains(x), (0...32767).contains(y) else { return nil }
  guard let size = attribute(window, "AXSize"), CFGetTypeID(size) == AXValueGetTypeID() else {
    return nil
  }
  var dimensions = CGSize.zero
  guard AXValueGetValue(size as! AXValue, .cgSize, &dimensions),
    x < Int(dimensions.width), y < Int(dimensions.height)
  else { return nil }
  return [
    "by": "point", "x": x, "y": y, "width": Int(dimensions.width), "height": Int(dimensions.height),
  ]
}
let roles = [
  "AXButton": "button", "AXPopUpButton": "button", "AXCheckBox": "checkbox", "AXLink": "link",
  "AXTextField": "textbox", "AXTextArea": "textbox", "AXRadioButton": "radio",
  "AXMenuItem": "menuitem", "AXComboBox": "combobox",
]
func target(_ hit: AXUIElement, _ p: CGPoint) -> Message? {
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
  return point(hit, p)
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
  var down: (CGPoint, Message?)?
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
  func handle(_ type: CGEventType, _ event: CGEvent) {
    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
      fail("macOS interrupted the recording. Review the steps captured so far.")
    }
    guard !paused, app.isActive || directed else {
      down = nil
      last = ""
      return
    }
    let p = event.location
    switch type {
    case .leftMouseDown:
      watchEdit(nil)
      var node: AXUIElement?
      if AXUIElementCopyElementAtPosition(ax, Float(p.x), Float(p.y), &node) == .success, let node {
        var owner: pid_t = 0
        AXUIElementGetPid(node, &owner)
        if owner == app.processIdentifier { watchEdit(node) }
        down = (p, owner == app.processIdentifier ? target(node, p) : nil)
      } else {
        down = (p, nil)
      }
    case .leftMouseUp:
      defer { down = nil }
      guard let (start, selected) = down, let selected, hypot(start.x - p.x, start.y - p.y) < 6,
        event.flags.intersection([.maskCommand, .maskShift, .maskAlternate, .maskControl]).isEmpty
      else {
        gap()
        return
      }
      add(["kind": "click", "target": selected])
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
      if modifiers == [.maskCommand], key == 0 {
        add(["kind": "press", "key": "Meta+a"])
        return
      }
      if modifiers == [.maskShift], key == 48 {
        add(["kind": "press", "key": "Shift+Tab"])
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
      .leftMouseDown, .leftMouseUp, .rightMouseDown, .scrollWheel, .keyDown,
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
    emit(["kind": "recording"])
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
