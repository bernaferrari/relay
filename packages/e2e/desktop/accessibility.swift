import AVFoundation
import AppKit
import CryptoKit
import ScreenCaptureKit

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
let inactiveSession = "Unlock this Mac and return to the runner’s desktop session before replay."
func activeDesktop() -> Bool {
  guard let state = CGSessionCopyCurrentDictionary() as? [String: Any] else { return false }
  return state["kCGSSessionOnConsoleKey"] as? Bool == true
    && state["kCGSessionLoginDoneKey"] as? Bool == true
    && state["CGSSessionScreenIsLocked"] as? Bool != true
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
// The ordinary locator tree deliberately skips password fields. For pixels we need
// a separate, complete inspection including non-interactive and hidden children.
// Refuse the whole frame if a protected field exists or a read was incomplete.
func captureAllowed(_ window: AXUIElement) -> Bool {
  let keys = ["AXRole", "AXSubrole", "AXProtectedContent", "AXChildren"] as CFArray
  var remaining = 15000
  func absent(_ value: AnyObject) -> Bool {
    if CFGetTypeID(value) == CFNullGetTypeID() { return true }
    var error = AXError.success
    guard CFGetTypeID(value) == AXValueGetTypeID(),
      AXValueGetValue(value as! AXValue, .axError, &error)
    else { return false }
    return error == .attributeUnsupported || error == .noValue
  }
  func safe(_ node: AXUIElement, _ depth: Int) -> Bool {
    remaining -= 1
    guard remaining > 0, depth < 80 else { return false }
    var values: CFArray?
    guard AXUIElementCopyMultipleAttributeValues(node, keys, [], &values) == .success,
      let fields = values as? [AnyObject], fields.count == 4,
      let role = fields[0] as? String, !role.isEmpty, role != "AXApplication"
    else { return false }
    if let type = fields[1] as? String {
      if type.contains("Secure") || type.contains("Password") { return false }
    } else if !absent(fields[1]) {
      return false
    }
    guard fields[2] as? Bool == false || absent(fields[2]) else { return false }
    if let children = fields[3] as? [AXUIElement] {
      return children.allSatisfy { safe($0, depth + 1) }
    }
    return absent(fields[3])
  }
  return safe(window, 0)
}
func frame(_ node: AXUIElement) -> CGRect? {
  guard let pos = read(node, "AXPosition"), let size = read(node, "AXSize") else { return nil }
  return decodeFrame(pos, size)
}
func decodeFrame(_ position: CFTypeRef?, _ dimensions: CFTypeRef?) -> CGRect? {
  var p = CGPoint.zero
  var s = CGSize.zero
  guard let pos = position, let size = dimensions,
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
// Editable search boxes can be exposed as AXComboBox. Only target one
// through an explicit locator and only when AXValue itself is writable.
func writableCombo(_ node: AXUIElement) -> Bool {
  guard read(node, "AXRole") as? String == "AXComboBox", !secure(node) else { return false }
  var writable: DarwinBoolean = false
  return AXUIElementIsAttributeSettable(node, kAXValueAttribute as CFString, &writable) == .success
    && writable.boolValue
}
func labelKeys(_ role: String) -> [String] {
  role == "textbox" || role == "combobox"
    ? ["AXDescription", "AXPlaceholderValue"] : ["AXTitle", "AXDescription"]
}
func name(_ node: AXUIElement, _ role: String, labels: [String: CFTypeRef]? = nil) -> String {
  for key in labelKeys(role) {
    let field = labels == nil ? read(node, key) : labels?[key]
    if let value = field as? String, !value.isEmpty { return value }
  }
  return role == "text" ? fieldValue(node) ?? "" : ""
}

// Snapshot reads are local to one visit. Never batch AXValue or reuse these
// fields for a later action. Only request labels after checking protection.
private let treeKeys = ["AXRole", "AXSubrole", "AXProtectedContent", "AXChildren"]
private let layoutKeys = ["AXIdentifier", "AXPosition", "AXSize", "AXEnabled", "AXHidden"]
private func snapshotFields(_ node: AXUIElement, _ keys: [String]) -> [String: CFTypeRef] {
  var raw: CFArray?
  let status = AXUIElementCopyMultipleAttributeValues(node, keys as CFArray, [], &raw)
  let items = raw as? [AnyObject]
  let complete = status == .success && items?.count == keys.count
  var fields = [String: CFTypeRef](minimumCapacity: keys.count)
  for (index, key) in keys.enumerated() {
    if complete, let item = items?[index] {
      let type = CFGetTypeID(item)
      if type == CFNullGetTypeID() { continue }
      if type != AXValueGetTypeID() || AXValueGetType(item as! AXValue) != .axError {
        fields[key] = item
        continue
      }
      var error = AXError.success
      if AXValueGetValue(item as! AXValue, .axError, &error),
        error == .attributeUnsupported || error == .noValue
      {
        continue
      }
    }
    // Nonconforming providers can reject the batch, truncate it, or fail
    // individual attributes. Retry just the unresolved fields directly.
    var value: CFTypeRef?
    let result = AXUIElementCopyAttributeValue(node, key as CFString, &value)
    if result == .success {
      fields[key] = value
    } else if result != .attributeUnsupported && result != .noValue,
      key == "AXSubrole" || key == "AXProtectedContent"
    {
      // An unreadable protection flag is not evidence that the field is safe.
      return [:]
    }
  }
  return fields
}

// Sample only the launched or attached process, never its argument list,
// environment or other applications. Both counters are in Mach clock ticks.
final class ProcessSampler {
  let pid: pid_t
  let queue = DispatchQueue(label: "relay.desktop.metrics")
  private var timer: DispatchSourceTimer?
  private var samples: [Object] = []
  private var previous: (clock: UInt64, cpu: UInt64)?
  init(_ pid: pid_t) {
    self.pid = pid
    let source = DispatchSource.makeTimerSource(queue: queue)
    timer = source
    source.schedule(deadline: .now(), repeating: .milliseconds(500))
    source.setEventHandler { [weak self] in self?.sample() }
    source.resume()
  }
  private func sample() {
    var task = proc_taskinfo()
    let length = Int32(MemoryLayout<proc_taskinfo>.stride)
    guard samples.count < 600, proc_pidinfo(pid, PROC_PIDTASKINFO, 0, &task, length) == length
    else {
      timer?.cancel()
      return
    }
    let current = (clock: mach_absolute_time(), cpu: task.pti_total_user + task.pti_total_system)
    defer { previous = current }
    guard let last = previous, current.clock > last.clock, current.cpu >= last.cpu else { return }
    let percent = 100 * Double(current.cpu - last.cpu) / Double(current.clock - last.clock)
    samples.append([
      "at": epoch(), "cpuPercent": (percent * 10).rounded() / 10,
      "rssBytes": task.pti_resident_size,
    ])
  }
  func finish() -> [Object] {
    timer?.cancel()
    return queue.sync { samples }
  }
}

func epoch() -> Int64 { Int64(Date().timeIntervalSince1970 * 1000) }

// AppKit can present the window controls as a separate, same-process
// surface while a single-window stream is running. Only recognize that
// narrow region when it spans all three real accessibility buttons. The
// stream itself still excludes every other window, including this one.
func matchesWindowControls(
  panel: CGRect, owner: pid_t?, pid: pid_t, bounds: CGRect, buttons: [CGRect]
) -> Bool {
  guard owner == pid, buttons.count == 3, !panel.isEmpty, bounds.contains(panel),
    panel.maxY <= bounds.minY + 48, panel.maxX <= bounds.minX + 128,
    buttons.allSatisfy({ button in
      (8...24).contains(button.width) && (8...24).contains(button.height)
        && bounds.contains(button)
        && panel.contains(CGPoint(x: button.midX, y: button.midY))
    }),
    buttons[0].maxX <= buttons[1].minX, buttons[1].maxX <= buttons[2].minX
  else { return false }
  let cluster = buttons.reduce(CGRect.null) { $0.union($1) }
  return cluster.insetBy(dx: -10, dy: -10).contains(panel) && panel.height <= cluster.height + 8
}

func windowControlFrames(_ window: AXUIElement) -> [CGRect] {
  ["AXCloseButton", "AXMinimizeButton", "AXZoomButton"].compactMap { key in
    guard let button = element(read(window, key)), read(button, "AXRole") as? String == "AXButton",
      let role = read(button, "AXSubrole") as? String,
      role == key || (key == "AXZoomButton" && role == "AXFullScreenButton")
    else { return nil }
    return frame(button)
  }
}

// A covered frame is never encoded. Identity, focus and protection failures
// permanently invalidate the entire recording, even during an occlusion.
enum FrameGate {
  case clear, covered
  case refused(String)
  var issue: String? {
    switch self {
    case .clear: return nil
    case .covered: return "Another window covered the test window."
    case .refused(let message): return message
    }
  }
}
@available(macOS 14.2, *)
final class WindowMovie: NSObject, SCStreamOutput, SCStreamDelegate {
  private let queue = DispatchQueue(label: "relay.desktop.movie")
  private let writer: AVAssetWriter
  private var encode: ((CMSampleBuffer) throws -> Bool)?
  private var finishEncoding: (() -> Void)?
  private let gate: () -> FrameGate
  private var skipped = 0
  private var stream: SCStream?
  private var first: CMTime?
  private var startedAt: Int64?
  private var issue: String?
  private var frames = 0
  private var finished = false

  init(path: String, width: Int, height: Int, gate: @escaping () -> FrameGate) throws {
    self.gate = gate
    writer = try AVAssetWriter(outputURL: URL(fileURLWithPath: path), fileType: .mp4)
    let input = AVAssetWriterInput(
      mediaType: .video,
      outputSettings: [
        AVVideoCodecKey: AVVideoCodecType.h264,
        AVVideoWidthKey: width,
        AVVideoHeightKey: height,
        AVVideoCompressionPropertiesKey: [
          AVVideoAverageBitRateKey: 1_200_000, AVVideoMaxKeyFrameIntervalKey: 10,
          AVVideoAllowFrameReorderingKey: false,
        ],
      ])
    super.init()
    guard writer.canAdd(input) else { throw CocoaError(.fileWriteUnknown) }
    #if compiler(>=6.2)
      if #available(macOS 26.0, *) {
        let receiver = writer.inputReceiver(for: input)
        try writer.start()
        encode = { sample in
          try receiver.appendImmediately(CMReadySampleBuffer(unsafeBuffer: sample))
        }
        finishEncoding = { receiver.finish() }
      } else {
        try setupLegacy(input)
      }
    #else
      try setupLegacy(input)
    #endif
  }

  @available(macOS, introduced: 14.2, deprecated: 26.0)
  private func setupLegacy(_ input: AVAssetWriterInput) throws {
    input.expectsMediaDataInRealTime = true
    writer.add(input)
    encode = { sample in input.isReadyForMoreMediaData && input.append(sample) }
    finishEncoding = { input.markAsFinished() }
    guard writer.startWriting() else { throw CocoaError(.fileWriteUnknown) }
  }

  func start(window: SCWindow, config: SCStreamConfiguration) async throws {
    let source = SCStream(
      filter: SCContentFilter(desktopIndependentWindow: window),
      configuration: config, delegate: self)
    try source.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
    try await source.startCapture()
    stream = source
  }

  func stream(_ stream: SCStream, didStopWithError error: Error) {
    queue.async {
      if !self.finished && self.issue == nil { self.issue = "Window capture stopped unexpectedly." }
    }
  }
  func stream(
    _ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer,
    of type: SCStreamOutputType
  ) {
    guard type == .screen, issue == nil, !finished else { return }
    guard sampleBuffer.isValid,
      let attachments = CMSampleBufferGetSampleAttachmentsArray(
        sampleBuffer, createIfNecessary: false)
        as? [[SCStreamFrameInfo: Any]],
      let raw = attachments.first?[.status] as? Int, let status = SCFrameStatus(rawValue: raw)
    else {
      issue = "The recording contained an unreadable frame."
      return
    }
    if status == .idle { return }
    if status == .started && sampleBuffer.imageBuffer == nil { return }
    guard status == .complete || status == .started else {
      issue = "The window stopped presenting frames."
      return
    }
    append(sampleBuffer)
  }

  func append(_ sample: CMSampleBuffer) {
    guard issue == nil, !finished else { return }
    let timestamp = sample.presentationTimeStamp
    guard sample.dataReadiness == .ready, timestamp.isNumeric else {
      issue = "The recording contained an unreadable frame."
      return
    }
    switch gate() {
    case .covered:
      skipped += 1
      return
    case .refused(let message):
      issue = message
      return
    case .clear: break
    }
    if first == nil {
      first = timestamp
      startedAt = epoch()
      writer.startSession(atSourceTime: timestamp)
    }
    guard let start = startedAt, epoch() - start < 300_000 else {
      issue = "The recording exceeded five minutes."
      return
    }
    do {
      // Real-time encoders can be busy. Never queue an old frame for a
      // later privacy check, and distinguish backpressure from writer errors.
      if try encode?(sample) == true {
        frames += 1
      } else if writer.status != .writing {
        issue = "The video encoder stopped."
      }
    } catch {
      issue = "The video encoder stopped."
    }
  }
  func finish() async -> Object {
    // A picker or sheet may still be animating out after its AX element
    // vanishes. Drop covered frames and wait briefly for a clear final gate.
    // A refusal is permanent and is never retried.
    let deadline = ProcessInfo.processInfo.systemUptime + 1.2
    var reason: String?
    while true {
      let done = queue.sync { () -> Bool in
        let result = issue.map(FrameGate.refused) ?? gate()
        if case .covered = result, ProcessInfo.processInfo.systemUptime < deadline {
          return false
        }
        finished = true
        reason = result.issue
        return true
      }
      if done { break }
      try? await Task.sleep(nanoseconds: 100_000_000)
    }
    let end = epoch()
    if let source = stream {
      try? await source.stopCapture()
      stream = nil
    }
    guard reason == nil, frames > 0, let start = startedAt, let first, end > start,
      end - start <= 300_000,
      writer.status == .writing
    else {
      writer.cancelWriting()
      return ["issue": reason ?? "No verified video frames were available."]
    }
    let duration = CMTime(value: end - start, timescale: 1000)
    writer.endSession(atSourceTime: CMTimeAdd(first, duration))
    finishEncoding?()
    await writer.finishWriting()
    guard writer.status == .completed else {
      return ["issue": "Window recording could not finish."]
    }
    var video: Object = ["path": "desktop-window.mp4", "startedAt": start, "endedAt": end]
    if skipped > 0 { video["coveredFrames"] = skipped }
    return ["video": video]
  }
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
  let replaceableValues: Set<String>
  let allowWindowCapture: Bool
  let background: Bool
  var pinnedWindow: AXUIElement?
  var handles: [String: Handle] = [:]
  var previousWindow: AXUIElement?
  var ready: Object = ["ready": true]
  private var sampler: ProcessSampler?
  private var moviePath: String?
  private var endMovie: (() async -> Object)?
  init(_ request: Object) throws {
    replaceableValues = Set(request["replaceableValues"] as? [String] ?? [])
    allowPoints = request["physicalInput"] as? Bool == true
    allowWindowCapture = request["windowCapture"] as? Bool == true
    background = request["background"] as? Bool == true
    moviePath = request["tracePath"] as? String
    if background && moviePath != nil { fail("Desktop traces require a foreground test window.") }
    if background && (allowWindowCapture || allowPoints || request["attach"] as? Bool != true) {
      fail("Background control requires an attached app without physical input.")
    }
    guard activeDesktop() else { fail(inactiveSession) }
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
    let version = ProcessInfo.processInfo.operatingSystemVersion
    #if arch(arm64)
      let architecture = "arm64"
    #else
      let architecture = "x86_64"
    #endif
    ready["platform"] =
      "macOS \(version.majorVersion).\(version.minorVersion).\(version.patchVersion) \(architecture)"
    ready["release"] = bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
    ready["build"] = bundle.object(forInfoDictionaryKey: "CFBundleVersion") as? String
    if moviePath != nil { sampler = ProcessSampler(pid) }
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
      let tree = snapshotFields(node, treeKeys)
      guard let raw = tree["AXRole"] as? String, raw != "AXApplication" else { return }
      let subrole = tree["AXSubrole"] as? String
      guard tree["AXSubrole"] == nil || subrole != nil,
        subrole?.contains("Secure") != true, subrole?.contains("Password") != true,
        tree["AXProtectedContent"] == nil || tree["AXProtectedContent"] as? Bool == false
      else { return }
      var next = parent
      if let role = roles[raw] {
        let fields = snapshotFields(node, layoutKeys + labelKeys(role))
        let label = name(node, role, labels: fields)
        let identifier = fields["AXIdentifier"] as? String ?? ""
        nextHandle += 1
        let key = String(nextHandle)
        let rect = decodeFrame(fields["AXPosition"], fields["AXSize"]) ?? .zero
        var row: Object = [
          "parent": parent, "id": key, "role": role,
          "name": String(label.prefix(4096)), "testId": String(identifier.prefix(512)),
          "disabled": fields["AXEnabled"] as? Bool == false,
          "hidden": !bounds.intersects(rect) || rect.isEmpty
            || fields["AXHidden"] as? Bool == true,
          "rect": [
            "x": rect.minX - bounds.minX, "y": rect.minY - bounds.minY, "width": rect.width,
            "height": rect.height,
          ],
        ]
        if role == "textbox", let text = fieldValue(node) {
          row["value"] = text.count > 1024 ? "[occupied]" : text
        }
        if role == "radio" || role == "checkbox", let value = read(node, "AXValue") as? NSNumber,
          value.intValue == 0 || value.intValue == 1 {
          row["checked"] = value.boolValue
        }
        handles[key] = Handle(node: node, role: role, label: label, identifier: identifier)
        next = rows.count
        rows.append(row)
      }
      for child in tree["AXChildren"] as? [AXUIElement] ?? [] where !overflow {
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
  func startMovieIfReady() async {
    guard let path = moviePath, endMovie == nil else { return }
    guard #available(macOS 14.2, *), CGPreflightScreenCaptureAccess() else {
      endMovie = { ["issue": "Window recording requires macOS 14.2 and Screen Recording access."] }
      return
    }
    // An attached app may only gain focus after the first action. Wait for
    // the tested window without activating it from the capture path.
    guard activeDesktop(), let window = window(), focused(window),
      let bounds = frame(window), !bounds.isEmpty,
      let id = windowNumber(bounds)
    else { return }
    endMovie = { ["issue": "The window was protected or unavailable for recording."] }
    let gate = { [weak self] () -> FrameGate in
      guard let self, activeDesktop(), self.focused(window), frame(window) == bounds,
        self.windowNumber(bounds) == id,
        let above = CGWindowListCopyWindowInfo(
          [.optionOnScreenAboveWindow, .excludeDesktopElements],
          CGWindowID(id)) as? [Object]
      else { return .refused("The test window moved or lost focus.") }
      var covered = false
      for item in above where item[kCGWindowLayer as String] as? Int == 0 {
        guard let raw = item[kCGWindowBounds as String] as? [String: CGFloat],
          let rect = CGRect(dictionaryRepresentation: raw as CFDictionary)
        else { return .refused("An overlapping window could not be verified.") }
        if bounds.intersects(rect) && (item[kCGWindowAlpha as String] as? CGFloat ?? 1) > 0 {
          let owner = item[kCGWindowOwnerPID as String] as? pid_t
          if owner == self.pid
            && matchesWindowControls(
              panel: rect, owner: owner, pid: self.pid, bounds: bounds,
              buttons: windowControlFrames(window)
            )
          {
            continue
          }
          covered = true
        }
      }
      guard captureAllowed(window) else {
        return .refused("A control was protected or could not be verified.")
      }
      guard self.focused(window), frame(window) == bounds else {
        return .refused("The test window moved or lost focus.")
      }
      return covered ? .covered : .clear
    }
    do {
      let content = try await SCShareableContent.excludingDesktopWindows(
        true, onScreenWindowsOnly: true)
      guard let match = content.windows.first(where: { Int64($0.windowID) == id }),
        match.owningApplication?.processID == pid, match.frame == bounds, gate().issue == nil
      else { return }
      let config = SCStreamConfiguration()
      config.ignoreShadowsSingleWindow = true
      config.includeChildWindows = false
      config.showsCursor = false
      config.capturesAudio = false
      config.minimumFrameInterval = CMTime(value: 1, timescale: 5)
      config.queueDepth = 3
      config.pixelFormat = kCVPixelFormatType_32BGRA
      let scale = min(1, 1440 / max(bounds.width, bounds.height))
      config.width = max(2, Int(bounds.width * scale) / 2 * 2)
      config.height = max(2, Int(bounds.height * scale) / 2 * 2)
      let movie = try WindowMovie(
        path: path, width: config.width, height: config.height, gate: gate)
      try await movie.start(window: match, config: config)
      endMovie = { await movie.finish() }
    } catch {
      endMovie = { ["issue": "ScreenCaptureKit could not start the window recording."] }
    }
  }
  func finishTrace() async {
    guard let sampler else { return }
    let samples = sampler.finish()
    var result: Object = await endMovie?() ?? ["issue": "No focused test window was observed."]
    result["samples"] = samples
    send(["trace": result])
  }

  func capture() async -> Object {
    guard allowWindowCapture else { return ["error": "Window evidence is disabled."] }
    guard #available(macOS 14.2, *) else {
      return ["error": "Window evidence requires macOS 14.2 or later."]
    }
    guard CGPreflightScreenCaptureAccess() else {
      return [
        "error": "Allow Screen Recording for the E2E runner and restart it to save window evidence."
      ]
    }
    let refused = [
      "error": "The test window changed or could not be identified. No image was saved."
    ]
    let withheld = [
      "error": "Protected content or an incomplete accessibility read prevented window capture."
    ]
    guard activeDesktop(),
      child?.isRunning ?? (attached?.isTerminated == false),
      let window = window(), let bounds = frame(window), !bounds.isEmpty,
      let id = windowNumber(bounds)
    else { return refused }
    // A switch to another document between the last check and this request
    // must not attach an unrelated window to that check.
    if let previousWindow, !CFEqual(window, previousWindow) { return refused }
    func stillCurrent() -> Bool {
      guard activeDesktop(),
        child?.isRunning ?? (attached?.isTerminated == false),
        let current = self.window(), CFEqual(current, window),
        frame(window) == bounds, windowNumber(bounds) == id
      else { return false }
      return true
    }
    do {
      let content = try await SCShareableContent.excludingDesktopWindows(
        true, onScreenWindowsOnly: true)
      guard let match = content.windows.first(where: { Int64($0.windowID) == id }),
        match.owningApplication?.processID == pid, match.frame == bounds
      else { return refused }
      // A desktop-independent filter excludes overlays, other windows of this
      // process and other apps even if they cover the test window. No fallback
      // to display capture or a crop of the user's desktop.
      let filter = SCContentFilter(desktopIndependentWindow: match)
      let config = SCStreamConfiguration()
      config.ignoreShadowsSingleWindow = true
      config.includeChildWindows = false
      config.showsCursor = false
      let scale = min(1, 1920 / max(bounds.width, bounds.height))
      config.width = max(1, Int((bounds.width * scale).rounded()))
      config.height = max(1, Int((bounds.height * scale).rounded()))
      guard captureAllowed(window) else { return withheld }
      guard stillCurrent() else { return refused }
      let image = try await SCScreenshotManager.captureImage(
        contentFilter: filter, configuration: config)
      guard stillCurrent() else { return refused }
      guard captureAllowed(window) else { return withheld }
      guard stillCurrent(),
        let png = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])
      else { return refused }
      return ["png": png.base64EncodedString()]
    } catch { return refused }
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
    if action == "tap" || action == "fill" || action == "hover" {
      guard let id = request["id"] as? String, handles[id] != nil else { return stale }
    }
    // A different document in the same process may already be frontmost.
    // Stop before a retry can rebind a key or a gesture to that document.
    if let previousWindow, !CFEqual(previousWindow, window) {
      return ["error": "The test window changed. No input was delivered."]
    }
    // Activation is asynchronous. An AX press can return success while
    // the old window still owns focus and the target ignores the action.
    // Wait only before delivery. Never repeat an input after dispatch.
    if !focused(window) {
      AXUIElementPerformAction(window, kAXRaiseAction as CFString)
      process.activate(options: [])
      let deadline = ProcessInfo.processInfo.systemUptime + 2
      while !focused(window) {
        var input = pollfd(fd: STDIN_FILENO, events: Int16(POLLIN), revents: 0)
        guard ProcessInfo.processInfo.systemUptime < deadline, activeDesktop(),
          poll(&input, 1, 0) == 0
        else {
          return ["error": "The test window did not gain focus. No input was delivered."]
        }
        Thread.sleep(forTimeInterval: 0.025)
      }
      guard frame(window) == bounds else { return stale }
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
      guard activeDesktop(), focused(window) else { return refused }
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
      guard activeDesktop(), focused(window), frame(window) == bounds else { return refused }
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
    guard activeDesktop(), focused(window) else { return refused }
    if action == "tap" {
      return AXUIElementPerformAction(node, kAXPressAction as CFString) == .success ? [:] : refused
    }
    if action == "hover" {
      guard let rect = frame(node), !rect.intersection(bounds).isEmpty,
        let move = CGEvent(mouseEventSource: nil, mouseType: .mouseMoved,
          mouseCursorPosition: CGPoint(x: rect.intersection(bounds).midX, y: rect.intersection(bounds).midY),
          mouseButton: .left), focused(window), activeDesktop()
      else { return refused }
      move.postToPid(pid)
      return [:]
    }
    guard action == "fill" || action == "type", let text = request["value"] as? String,
      roles[read(node, "AXRole") as? String ?? ""] == "textbox" || (action == "fill" && writableCombo(node)),
      !secure(node), let current = fieldValue(node),
      current.isEmpty || (action == "fill" && replaceableValues.contains(current))
    else { return refused }
    AXUIElementSetAttributeValue(node, "AXFocused" as CFString, kCFBooleanTrue)
    guard activeDesktop(), focused(window), fieldValue(node) == current else { return refused }
    return AXUIElementSetAttributeValue(node, "AXValue" as CFString, text as CFString) == .success
      ? [:] : refused
  }
  func inBackground() -> Bool {
    attached?.isActive == false && attached?.isHidden == false
  }

  // Hand off only an exact, freshly checked window and control. The background
  // session never enters input(), which can raise a window or post key events.
  func backgroundTarget(
    _ request: Object, _ action: String, _ window: AXUIElement,
    _ bounds: CGRect
  ) -> Object {
    let refused = ["error": "Could not verify the background control. No action was sent."]
    guard let id = windowNumber(bounds), inBackground(),
      read(ax, "AXFrontmost") as? Bool == false
    else { return refused }
    var target: Object = [
      "pid": pid, "windowId": id, "x": bounds.minX, "y": bounds.minY,
      "width": bounds.width, "height": bounds.height,
    ]
    if action == "press" && request["value"] as? String == "Escape" { return ["target": target] }
    guard action == "tap" || action == "fill",
      let token = request["id"] as? String, let handle = handles[token],
      previousWindow.map({ CFEqual($0, window) }) == true, !secure(handle.node),
      roles[read(handle.node, "AXRole") as? String ?? ""] == handle.role,
      name(handle.node, handle.role) == handle.label,
      (read(handle.node, "AXIdentifier") as? String ?? "") == handle.identifier,
      read(handle.node, "AXEnabled") as? Bool != false,
      read(handle.node, "AXHidden") as? Bool != true,
      let rect = frame(handle.node), !rect.isEmpty,
      action != "fill" || (handle.role == "textbox" && fieldValue(handle.node) == "")
    else { return refused }
    let point = CGPoint(x: floor(rect.midX), y: floor(rect.midY))
    guard bounds.contains(point), safeHit(point, window) else { return refused }
    var hit: AXUIElement?
    guard AXUIElementCopyElementAtPosition(ax, Float(point.x), Float(point.y), &hit) == .success
    else { return refused }
    for _ in 0..<24 {
      guard let node = hit, !secure(node) else { return refused }
      if CFEqual(node, handle.node) {
        target["control"] =
          [
            "role": handle.role, "name": handle.label,
            "x": rect.minX, "y": rect.minY, "width": rect.width, "height": rect.height,
          ] as Object
        return ["target": target]
      }
      hit = element(read(node, "AXParent"))
    }
    return refused
  }

  func dispatch(_ request: Object) -> Object {
    guard activeDesktop() else { return ["error": inactiveSession] }
    guard child?.isRunning ?? (attached?.isTerminated == false) else {
      return ["error": "The test app exited or handed off to a running copy."]
    }
    guard let window = window(), let bounds = frame(window), !bounds.isEmpty else {
      return ["stale": true]
    }
    let action = request["action"] as? String ?? ""
    if background {
      guard inBackground(), read(ax, "AXFrontmost") as? Bool == false else {
        return ["error": "Keep the test app visible behind another app during background runs."]
      }
      if let pinnedWindow, !CFEqual(pinnedWindow, window) {
        return ["error": "The background window changed. Stopping the test."]
      }
      pinnedWindow = window
      if action != "read" { return backgroundTarget(request, action, window, bounds) }
    }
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
send(session.ready)
while let line = readLine() {
  guard let request = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? Object else {
    break
  }
  await session.startMovieIfReady()
  if request["action"] as? String == "windowCapture" {
    send(await session.capture())
  } else {
    autoreleasepool { send(session.dispatch(request)) }
  }
}
await session.finishTrace()
session.close()
