import AppKit

// Resolve controls only in the process launched for this test. Another window with
// the same bundle ID may belong to a signed-in user.
let args = CommandLine.arguments
guard args.count >= 2, let pid = Int32(args[1]), AXIsProcessTrusted() else { exit(1) }
guard let process = NSRunningApplication(processIdentifier: pid),
  process.bundleIdentifier == "com.todesktop.230313mzl4w4u92"
else { exit(2) }

func read(_ node: AXUIElement, _ key: String) -> CFTypeRef? {
  var value: CFTypeRef?
  AXUIElementCopyAttributeValue(node, key as CFString, &value)
  return value
}

struct Frame: Encodable {
  let x, y, width, height: CGFloat
  init?(_ node: AXUIElement) {
    var p = CGPoint.zero
    var s = CGSize.zero
    guard let pos = read(node, "AXPosition"), let size = read(node, "AXSize"),
      CFGetTypeID(pos) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID(),
      AXValueGetValue(pos as! AXValue, .cgPoint, &p), AXValueGetValue(size as! AXValue, .cgSize, &s)
    else { return nil }
    x = p.x
    y = p.y
    width = s.width
    height = s.height
  }
}

struct Control: Encodable {
  let index: Int
  let parentIndex: Int?
  let bundleId: String
  let role, label: String
  let enabled, hittable: Bool
  let value: String?
  let rect: Frame?
}

let app = AXUIElementCreateApplication(pid)
AXUIElementSetAttributeValue(app, "AXManualAccessibility" as CFString, kCFBooleanTrue)
var nodes: [Control] = []
let actions = [
  "Log In", "New Chat", "Start from scratch", "This Mac", "Cloud, select environment",
  "Send message",
]
let roles = [
  "AXWindow", "AXButton", "AXHeading", "AXGroup", "AXMenu", "AXMenuItem", "AXTextArea",
  "AXComboBox", "AXPopUpButton", "AXStaticText",
]
func visit(_ node: AXUIElement, _ parent: Int?, _ depth: Int) {
  guard depth < 48, nodes.count < 8000, let role = read(node, "AXRole") as? String,
    role != "AXApplication"
  else { return }
  var next = parent
  if roles.contains(role) {
    let label =
      ["AXTitle", "AXDescription"].lazy.compactMap { read(node, $0) as? String }.first {
        !$0.isEmpty
      } ?? ""
    var value =
      (role == "AXTextArea" || role == "AXStaticText") ? read(node, "AXValue") as? String : nil
    // Chromium terminates the contenteditable paragraph with a layout newline.
    if role == "AXTextArea", label == "Prompt", value?.last == "\n" { value?.removeLast() }
    let name = role == "AXStaticText" && label.isEmpty ? value ?? "" : label
    let rect = Frame(node)
    let enabled = read(node, "AXEnabled") as? Bool ?? true
    let visible = (rect?.width ?? 0) > 0 && (rect?.height ?? 0) > 0
    let index = nodes.count
    if args.count >= 6 && index == Int(args[3]) {
      // Recheck the actual element just before dispatch, including the accessible name.
      let expected = args[5]
      let same =
        expected == name
        || (expected == "Select project" && role == "AXComboBox"
          && name.hasSuffix(", select project"))
        || (expected == "Account" && role == "AXPopUpButton"
          && parent.map { nodes[$0].label == "Sidebar" } == true)
      guard role == args[4], same, enabled, visible else { exit(2) }
      if args[2] == "fill" && role == "AXTextArea" && name == "Prompt" && args.count == 7
        && (value ?? "").isEmpty
      {
        AXUIElementSetAttributeValue(node, "AXFocused" as CFString, kCFBooleanTrue)
        exit(
          AXUIElementSetAttributeValue(node, "AXValue" as CFString, args[6] as CFString) == .success
            ? 0 : 3)
      }
      guard args[2] == "tap",
        actions.contains(name) || expected == "Account" || expected == "Select project"
      else { exit(3) }
      exit(AXUIElementPerformAction(node, "AXPress" as CFString) == .success ? 0 : 3)
    }
    nodes.append(
      Control(
        index: index, parentIndex: parent, bundleId: process.bundleIdentifier!, role: role,
        label: name, enabled: enabled, hittable: visible, value: value, rect: rect))
    next = index
  }
  for child in read(node, "AXChildren") as? [AXUIElement] ?? [] { visit(child, next, depth + 1) }
}
let windows = read(app, "AXWindows") as? [AXUIElement] ?? []
// Browser approval leaves the native web view in the background. AXPress
// may report success there without committing a selection in the popup.
// Raise only the fresh profile, after login and before opening the chat.
if args.count >= 6, args[2] == "tap", args[5] == "New Chat", windows.count == 1 {
  AXUIElementPerformAction(windows[0], kAXRaiseAction as CFString)
  process.activate(options: [])
}
for window in windows { visit(window, nil, 0) }
if args.count > 2 { exit(2) }
print(String(decoding: try JSONEncoder().encode(nodes), as: UTF8.self))
