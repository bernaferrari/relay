// A combo box receives focus instead of AXPress from the general helper.
// A popup can also overlap a text field. Only activate the requested picker item.
import AppKit

let args = CommandLine.arguments
guard args.count == 6, let x = Float(args[2]), let y = Float(args[3]) else { exit(1) }
let apps = NSRunningApplication.runningApplications(withBundleIdentifier: args[1])
guard apps.count == 1, let app = apps.first else { exit(1) }
let cursor = AXUIElementCreateApplication(app.processIdentifier)
var hit: AXUIElement?
AXUIElementCopyElementAtPosition(cursor, x, y, &hit)
while let node = hit {
  var role: CFTypeRef?
  AXUIElementCopyAttributeValue(node, kAXRoleAttribute as CFString, &role)
  if role as? String == args[4] {
    var label: CFTypeRef?
    AXUIElementCopyAttributeValue(node, kAXDescriptionAttribute as CFString, &label)
    var title: CFTypeRef?
    AXUIElementCopyAttributeValue(node, kAXTitleAttribute as CFString, &title)
    guard [title, label].contains(where: { ($0 as? String)?.hasSuffix(args[5]) == true }) else {
      exit(2)
    }
    exit(AXUIElementPerformAction(node, kAXPressAction as CFString) == .success ? 0 : 3)
  }
  var parent: CFTypeRef?
  guard AXUIElementCopyAttributeValue(node, kAXParentAttribute as CFString, &parent) == .success
  else { break }
  hit = (parent as! AXUIElement)
}
exit(4)
