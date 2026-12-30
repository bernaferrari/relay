// Appended by desktop-trace-probe.test.ts after loading the actual engine.
let controls = [15, 38, 61].map { CGRect(x: $0, y: 14, width: 16, height: 16) }
let chrome = CGRect(x: 6, y: 6, width: 66, height: 20)
func recognized(_ panel: CGRect, _ owner: pid_t?, _ frames: [CGRect] = controls) -> Bool {
  matchesWindowControls(
    panel: panel, owner: owner, pid: 42, bounds: CGRect(x: 0, y: 0, width: 700, height: 500),
    buttons: frames)
}
guard recognized(chrome, 42), !recognized(chrome, 77), !recognized(chrome, nil),
  !recognized(chrome, 42, []), !recognized(chrome, 42, Array(repeating: controls[0], count: 3)),
  !recognized(chrome.offsetBy(dx: 0, dy: 60), 42),
  !recognized(CGRect(x: 0, y: 0, width: 125, height: 45), 42)
else { fail("Window control geometry admitted an unrelated panel.") }
guard #available(macOS 14.2, *), CGPreflightScreenCaptureAccess() else {
  print("unavailable")
  exit(0)
}
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let frameRect = NSRect(x: 10, y: 10, width: 320, height: 180)
let testPanel = NSPanel(
  contentRect: frameRect, styleMask: [.nonactivatingPanel, .borderless], backing: .buffered,
  defer: false)
testPanel.hidesOnDeactivate = false
testPanel.ignoresMouseEvents = true
testPanel.isReleasedWhenClosed = false
testPanel.hasShadow = false
testPanel.animationBehavior = .none
testPanel.setFrame(frameRect, display: true)
testPanel.level = NSWindow.Level(rawValue: Int(CGWindowLevelForKey(.minimumWindow)))
guard testPanel.level.rawValue < Int(CGWindowLevelForKey(.desktopWindow)) else {
  fail("The panel must stay behind the desktop.")
}
testPanel.backgroundColor = .red
testPanel.orderBack(nil)
defer { testPanel.close() }
let number = CGWindowID(testPanel.windowNumber)
let content = try await SCShareableContent.excludingDesktopWindows(
  false, onScreenWindowsOnly: false)
guard
  let own = content.windows.first(where: {
    $0.windowID == number && $0.owningApplication?.processID == getpid()
  })
else { fail("Synthetic panel was unavailable.") }
let output = CommandLine.arguments[1]
let config = SCStreamConfiguration()
config.width = 320
config.height = 180
config.showsCursor = false
config.capturesAudio = false
config.includeChildWindows = false
config.ignoreShadowsSingleWindow = true
config.minimumFrameInterval = CMTime(value: 1, timescale: 5)
config.pixelFormat = kCVPixelFormatType_32BGRA
let sampler = ProcessSampler(getpid())
var validations = 0
let clip = try WindowMovie(path: output, width: config.width, height: config.height) {
  validations += 1
  if validations == 3 { return .covered }
  return own.owningApplication?.processID == getpid() && own.windowID == number
    ? .clear : .refused("Unexpected window.")
}
try await clip.start(window: own, config: config)
for i in 0..<8 {
  testPanel.backgroundColor = i % 2 == 0 ? .blue : .red
  testPanel.display()
  try await Task.sleep(nanoseconds: 300_000_000)
}
let report = await clip.finish()
if let issue = report["issue"] as? String { fail(issue) }
guard (report["video"] as? Object)?["coveredFrames"] as? Int == 1 else {
  fail("Covered video sample was not discarded.")
}
let samples = sampler.finish()
let asset = AVURLAsset(url: URL(fileURLWithPath: output))
let tracks = try await asset.loadTracks(withMediaType: .video)
let audio = try await asset.loadTracks(withMediaType: .audio)
let duration = try await asset.load(.duration).seconds
let generator = AVAssetImageGenerator(asset: asset)
generator.requestedTimeToleranceAfter = .zero
generator.requestedTimeToleranceBefore = .zero
var previousPixel: Bool?
var changes = 0
for instant in stride(from: 0.0, to: duration, by: 0.1) {
  let (image, _) = try await generator.image(at: CMTime(seconds: instant, preferredTimescale: 600))
  guard
    let color = NSBitmapImageRep(cgImage: image).colorAt(x: 150, y: 70)?.usingColorSpace(.deviceRGB)
  else { fail("Pixel not decoded.") }
  let red = color.redComponent > color.blueComponent
  if let last = previousPixel, red != last { changes += 1 }
  previousPixel = red
}
send([
  "duration": duration, "samples": samples.count, "audio": audio.count,
  "video": tracks.count, "changes": changes,
])
