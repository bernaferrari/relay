import AppKit
import CryptoKit

// Long-lived line protocol with the E2E worker. Neither user input nor the
// accessibility tree goes on the command line or into a file.
typealias Object = [String: Any]
func send(_ object: Object) {
  guard let data = try? JSONSerialization.data(withJSONObject: object) else { exit(1) }
  try? FileHandle.standardOutput.write(contentsOf: data + Data([10]))
}
func fail(_ message: String) -> Never {
  send(["error": message])
  exit(1)
}
func read(_ node: AXUIElement, _ key: String) -> CFTypeRef? {
  var value: CFTypeRef?
  AXUIElementCopyAttributeValue(node, key as CFString, &value)
  return value
}
func element(_ value: CFTypeRef?) -> AXUIElement? {
  guard let value, CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
  return (value as! AXUIElement)
}
func secure(_ node: AXUIElement) -> Bool {
  let kind = read(node, "AXSubrole") as? String ?? ""
  return kind.contains("Secure") || kind.contains("Password")
    || read(node, "AXProtectedContent") as? Bool == true
}
func frame(_ node: AXUIElement) -> CGRect? {
  var p = CGPoint.zero
  var s = CGSize.zero
  guard let pos = read(node, "AXPosition"), let size = read(node, "AXSize"),
    CFGetTypeID(pos) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID(),
    AXValueGetValue(pos as! AXValue, .cgPoint, &p), AXValueGetValue(size as! AXValue, .cgSize, &s)
  else { return nil }
  return CGRect(origin: p, size: s)
}
let roles = [
  "AXButton": "button", "AXPopUpButton": "button", "AXTextArea": "textbox",
  "AXTextField": "textbox", "AXGroup": "group", "AXStaticText": "text",
  "AXMenuItem": "menuitem", "AXMenu": "menu", "AXComboBox": "combobox",
  "AXLink": "link", "AXHeading": "heading", "AXCheckBox": "checkbox",
  "AXRadioButton": "radio", "AXTabGroup": "tablist", "AXImage": "image",
]
func fieldValue(_ node: AXUIElement) -> String? {
  guard !secure(node), var text = read(node, "AXValue") as? String else { return nil }
  if read(node, "AXRole") as? String == "AXTextArea", text.last == "\n" { text.removeLast() }
  return text
}
func name(_ node: AXUIElement, _ role: String) -> String {
  let keys =
    role == "textbox" || role == "combobox"
    ? ["AXDescription", "AXPlaceholderValue"] : ["AXTitle", "AXDescription"]
  for key in keys {
    if let value = read(node, key) as? String, !value.isEmpty { return value }
  }
  return role == "text" ? fieldValue(node) ?? "" : ""
}

struct Handle {
  let node: AXUIElement
  let role, label, identifier: String
}
final class Session {
  var child: Process?
  var profile: URL?
  let pid: pid_t
  let ax: AXUIElement
  var attached: NSRunningApplication?
  var lease: Int32 = -1
  var nextHandle: UInt64 = 0
  var allowPoints = false
  var handles: [String: Handle] = [:]
  var previousWindow: AXUIElement?
  init(_ request: Object) throws {
    allowPoints = request["physicalInput"] as? Bool == true
    guard AXIsProcessTrusted() else {
      fail("Allow Accessibility for the E2E runner in System Settings.")
    }
    guard let target = request["app"] as? String,
      let url = target.hasPrefix("/")
        ? URL(fileURLWithPath: target)
        : NSWorkspace.shared.urlForApplication(withBundleIdentifier: target),
      let bundle = Bundle(url: url), let executable = bundle.executableURL,
      let id = bundle.bundleIdentifier
    else { fail("The selected application is not installed.") }
    if request["attach"] as? Bool == true {
      let matching = NSRunningApplication.runningApplications(withBundleIdentifier: id).filter {
        $0.bundleURL?.resolvingSymlinksInPath() == url.resolvingSymlinksInPath()
      }
      guard matching.count == 1 else {
        fail("Expected one running copy of the selected application.")
      }
      attached = matching[0]
      pid = matching[0].processIdentifier
    } else {
      let task = Process()
      task.executableURL = executable
      task.standardOutput = FileHandle.nullDevice
      task.standardError = FileHandle.nullDevice
      task.standardInput = FileHandle.nullDevice
      if request["native"] as? Bool != true {
        // Chromium uses Unix sockets under user-data-dir. Keep the path short.
        let folder: URL
        if let name = request["profileName"] as? String {
          // Opt-in dedicated test accounts stay on this Mac. The caller cannot
          // point the driver at a person's browser profile or another app's data.
          guard name.range(of: "^[a-zA-Z0-9_-]{1,36}$", options: .regularExpression) != nil,
            let home = ProcessInfo.processInfo.environment["HOME"]
          else {
            fail("Choose a short test profile name.")
          }
          let key = SHA256.hash(data: Data((id + "/" + name).utf8)).prefix(12).map {
            String(format: "%02x", $0)
          }.joined()
          folder = URL(fileURLWithPath: home).appendingPathComponent(".relay/profiles/" + key)
          try FileManager.default.createDirectory(
            at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
          lease = Darwin.open(folder.path, O_RDONLY | O_NOFOLLOW | O_DIRECTORY)
          var info = stat()
          guard lease >= 0, fstat(lease, &info) == 0, info.st_uid == geteuid(),
            info.st_mode & 0o077 == 0,
            flock(lease, LOCK_EX | LOCK_NB) == 0
          else { fail("The test profile is busy or has unsafe permissions.") }
        } else {
          folder = URL(fileURLWithPath: "/private/tmp").appendingPathComponent(
            "relay-profile-" + UUID().uuidString)
          try FileManager.default.createDirectory(
            at: folder, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
          profile = folder
        }
        task.arguments = [
          "--user-data-dir=" + folder.path, "--new-window", "--disable-extensions",
          "--force-renderer-accessibility", "--disable-backgrounding-occluded-windows",
          "--disable-renderer-backgrounding", "--disable-background-timer-throttling",
        ]
      }
      do { try task.run() } catch {
        if let profile { try? FileManager.default.removeItem(at: profile) }
        throw error
      }
      child = task
      pid = task.processIdentifier
    }
    ax = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(ax, 0.8)
  }
  func close() {
    if let child, child.isRunning {
      child.terminate()
      for _ in 0..<40 where child.isRunning { Thread.sleep(forTimeInterval: 0.05) }
      if child.isRunning { kill(child.processIdentifier, SIGKILL) }
      child.waitUntilExit()
    }
    if lease >= 0 { Darwin.close(lease) }
    if let profile { try? FileManager.default.removeItem(at: profile) }
  }
  func window() -> AXUIElement? {
    AXUIElementSetAttributeValue(ax, "AXManualAccessibility" as CFString, kCFBooleanTrue)
    guard let windows = read(ax, "AXWindows") as? [AXUIElement] else { return nil }
    if windows.count == 1 { return windows.first }
    guard let focused = element(read(ax, "AXFocusedWindow")),
      windows.contains(where: { CFEqual($0, focused) })
    else { return nil }
    return focused
  }
  func snapshot(_ window: AXUIElement, _ bounds: CGRect) -> Object {
    var rows: [Object] = []
    var count = 0
    var overflow = false
    handles.removeAll(keepingCapacity: true)
    previousWindow = window
    func visit(_ node: AXUIElement, _ parent: Int, _ depth: Int) {
      count += 1
      guard depth < 80, count < 15000 else {
        overflow = true
        return
      }
      guard let raw = read(node, "AXRole") as? String, raw != "AXApplication" else { return }
      var next = parent
      if let role = roles[raw] {
        if secure(node) { return }
        let label = name(node, role)
        let identifier = read(node, "AXIdentifier") as? String ?? ""
        nextHandle += 1
        let key = String(nextHandle)
        let rect = frame(node) ?? .zero
        var row: Object = [
          "parent": parent, "id": key, "role": role,
          "name": String(label.prefix(4096)), "testId": String(identifier.prefix(512)),
          "disabled": read(node, "AXEnabled") as? Bool == false,
          "hidden": !bounds.intersects(rect) || rect.isEmpty
            || read(node, "AXHidden") as? Bool == true,
          "rect": [
            "x": rect.minX - bounds.minX, "y": rect.minY - bounds.minY, "width": rect.width,
            "height": rect.height,
          ],
        ]
        if role == "textbox", let text = fieldValue(node) {
          row["value"] = text.count > 1024 ? "[occupied]" : text
        }
        handles[key] = Handle(node: node, role: role, label: label, identifier: identifier)
        next = rows.count
        rows.append(row)
      }
      for child in read(node, "AXChildren") as? [AXUIElement] ?? [] where !overflow {
        visit(child, next, depth + 1)
      }
    }
    visit(window, -1, 0)
    if overflow { return ["error": "The accessibility tree exceeds the safe observation limit."] }
    return ["rows": rows, "width": bounds.width, "height": bounds.height]
  }
  func focused(_ window: AXUIElement) -> Bool {
    guard child?.isRunning ?? (attached?.isTerminated == false),
      read(ax, "AXFrontmost") as? Bool == true,
      let selected = element(read(ax, "AXFocusedWindow")), CFEqual(selected, window)
    else { return false }
    return true
  }
  func safeHit(_ point: CGPoint, _ window: AXUIElement) -> Bool {
    var node: AXUIElement?
    var owner: pid_t = 0
    guard AXUIElementCopyElementAtPosition(ax, Float(point.x), Float(point.y), &node) == .success,
      let hit = node, AXUIElementGetPid(hit, &owner) == .success, owner == pid,
      !secure(hit)
    else { return false }
    if CFEqual(hit, window) { return true }
    guard let parent = element(read(hit, "AXWindow")), CFEqual(parent, window)
    else { return false }
    return true
  }
  // AppKit dispatches PID-directed events by window number. Require a unique
  // visible match in this process so an overlapping panel cannot take a drop.
  func windowNumber(_ bounds: CGRect) -> Int64? {
    guard
      let visible = CGWindowListCopyWindowInfo(
        [.optionOnScreenOnly, .excludeDesktopElements],
        kCGNullWindowID) as? [Object]
    else { return nil }
    let matches = visible.compactMap { item -> Int64? in
      guard item[kCGWindowOwnerPID as String] as? pid_t == pid,
        let raw = item[kCGWindowBounds as String] as? [String: CGFloat],
        CGRect(dictionaryRepresentation: raw as CFDictionary) == bounds
      else { return nil }
      return item[kCGWindowNumber as String] as? Int64
    }
    return matches.count == 1 ? matches.first : nil
  }
  func pointer(_ request: Object, _ drag: Bool, _ window: AXUIElement, _ bounds: CGRect) -> Object {
    let refused = ["error": "Recheck the recorded points, app focus and window size before replay."]
    guard allowPoints, let previousWindow, CFEqual(previousWindow, window),
      let width = request["width"] as? Int, let height = request["height"] as? Int,
      (1...32767).contains(width), (1...32767).contains(height),
      CGFloat(width) == bounds.width, CGFloat(height) == bounds.height,
      let path = request["path"] as? [[String: Int]],
      drag ? (2...64).contains(path.count) : path.count == 1,
      let end = request["end"] as? Double, focused(window), let id = windowNumber(bounds)
    else { return refused }
    var points: [CGPoint] = []
    for offset in path {
      guard let x = offset["x"], let y = offset["y"], (0..<width).contains(x),
        (0..<height).contains(y)
      else { return refused }
      points.append(CGPoint(x: bounds.minX + CGFloat(x), y: bounds.minY + CGFloat(y)))
    }
    guard let first = points.first, let last = points.last,
      !drag || points.contains(where: { $0 != first }),
      points.allSatisfy({ safeHit($0, window) })
    else { return refused }
    // Never move the user's mouse. Recheck focus, geometry and the worker's
    // input pipe before each event, including the release that can commit a drop.
    func post(_ type: CGEventType, _ point: CGPoint) -> Bool {
      var input = pollfd(fd: STDIN_FILENO, events: 0, revents: 0)
      let kind: NSEvent.EventType =
        type == .leftMouseDown
        ? .leftMouseDown : type == .leftMouseUp ? .leftMouseUp : .leftMouseDragged
      // For a window in another process, NSEvent's CG bridge flips the Y
      // coordinate against the main display. AppKit then treats the result
      // as an offset from the top left of the named window. Setting the
      // CGEvent's global location afterwards would erase that local offset.
      let local = CGPoint(
        x: point.x - bounds.minX,
        y: CGDisplayBounds(CGMainDisplayID()).height - (point.y - bounds.minY))
      guard
        let event = NSEvent.mouseEvent(
          with: kind, location: local, modifierFlags: [],
          timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: Int(id), context: nil,
          eventNumber: 1, clickCount: 1, pressure: type == .leftMouseUp ? 0 : 1)?.cgEvent,
        focused(window), frame(window) == bounds,
        poll(&input, 1, 0) == 0, Date().timeIntervalSince1970 * 1000 < end
      else { return false }
      event.flags = []
      event.setIntegerValueField(.mouseEventClickState, value: 1)
      event.setIntegerValueField(.mouseEventWindowUnderMousePointer, value: id)
      event.setIntegerValueField(
        .mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: id)
      event.postToPid(pid)
      return true
    }
    guard post(.leftMouseDown, first) else { return refused }
    let interrupted = [
      "error": "Pointer input was interrupted. Inspect the result before running again."
    ]
    if drag {
      for point in points.dropFirst() {
        Thread.sleep(forTimeInterval: 0.016)
        guard post(.leftMouseDragged, point) else { return interrupted }
      }
      Thread.sleep(forTimeInterval: 0.016)
    }
    return post(.leftMouseUp, last) ? [:] : interrupted
  }
  func input(_ request: Object, _ action: String, _ window: AXUIElement, _ bounds: CGRect) -> Object
  {
    let stale = ["stale": true]
    let refused = ["error": "The control rejected the action. Check focus and the recorded action."]
    guard let process = NSRunningApplication(processIdentifier: pid) else { return stale }
    if action == "ready" {
      guard allowPoints, focused(window) else { return stale }
      previousWindow = window
      return [:]
    }
    if action == "point" || action == "drag" {
      return pointer(request, action == "drag", window, bounds)
    }
    if action == "tap" || action == "fill" {
      guard let id = request["id"] as? String, handles[id] != nil else { return stale }
    }
    if !process.isActive {
      AXUIElementPerformAction(window, kAXRaiseAction as CFString)
      process.activate(options: [])
    }
    if action == "press", let key = request["value"] as? String {
      let keys: [String: CGKeyCode] = [
        "Enter": 36, "Tab": 48, "Escape": 53, "Space": 49, "ArrowUp": 126,
        "ArrowDown": 125, "ArrowLeft": 123, "ArrowRight": 124, "a": 0, "f": 3, "k": 40, ",": 43,
        "p": 35,
      ]
      let parts = key.components(separatedBy: "+")
      guard let code = keys[parts.last ?? ""],
        parts.dropLast().allSatisfy({ $0 == "Meta" || $0 == "Shift" })
      else { return refused }
      var flags: CGEventFlags = []
      if parts.contains("Meta") { flags.insert(.maskCommand) }
      if parts.contains("Shift") { flags.insert(.maskShift) }
      for down in [true, false] {
        guard let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down) else {
          return refused
        }
        event.flags = flags
        event.postToPid(pid)
      }
      return [:]
    }
    if action == "swipe", let direction = request["direction"] as? String {
      let x: Int32 = direction == "left" ? 300 : direction == "right" ? -300 : 0
      let y: Int32 = direction == "up" ? 300 : direction == "down" ? -300 : 0
      guard
        let event = CGEvent(
          scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2, wheel1: y, wheel2: x,
          wheel3: 0)
      else { return refused }
      event.location = CGPoint(x: bounds.midX, y: bounds.midY)
      event.postToPid(pid)
      return [:]
    }
    let node: AXUIElement
    if action == "type" {
      guard let focus = element(read(ax, "AXFocusedUIElement")),
        roles[read(focus, "AXRole") as? String ?? ""] == "textbox"
      else { return refused }
      node = focus
    } else {
      guard let handle = handles[request["id"] as? String ?? ""],
        previousWindow.map({ CFEqual($0, window) }) == true,
        roles[read(handle.node, "AXRole") as? String ?? ""] == handle.role,
        !secure(handle.node), name(handle.node, handle.role) == handle.label,
        (read(handle.node, "AXIdentifier") as? String ?? "") == handle.identifier,
        read(handle.node, "AXEnabled") as? Bool != false, let rect = frame(handle.node),
        bounds.intersects(rect)
      else { return stale }
      node = handle.node
    }
    if action == "tap" {
      return AXUIElementPerformAction(node, kAXPressAction as CFString) == .success ? [:] : refused
    }
    guard action == "fill" || action == "type", let text = request["value"] as? String,
      roles[read(node, "AXRole") as? String ?? ""] == "textbox", fieldValue(node) == ""
    else { return refused }
    AXUIElementSetAttributeValue(node, "AXFocused" as CFString, kCFBooleanTrue)
    return AXUIElementSetAttributeValue(node, "AXValue" as CFString, text as CFString) == .success
      ? [:] : refused
  }
  func dispatch(_ request: Object) -> Object {
    guard child?.isRunning ?? (attached?.isTerminated == false) else {
      return ["error": "The test app exited or handed off to a running copy."]
    }
    guard let window = window(), let bounds = frame(window), !bounds.isEmpty else {
      return ["stale": true]
    }
    let action = request["action"] as? String ?? ""
    if action == "read" { return snapshot(window, bounds) }
    return input(request, action, window, bounds)
  }
}
// A cancelled worker can close stdout while an AX read finishes. Let EOF
// on stdin release the owned process and its temporary directory.
signal(SIGPIPE, SIG_IGN)
guard let line = readLine(),
  let start = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? Object,
  let session = try? Session(start)
else { fail("Could not launch the test application.") }
send(["ready": true])
while let line = readLine() {
  guard let request = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? Object else {
    break
  }
  autoreleasepool { send(session.dispatch(request)) }
}
session.close()
