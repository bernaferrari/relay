import assert from "node:assert/strict";
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { desktopEventSchema, type DesktopStep } from "../../protocol/src/desktop-recording.ts";
import { createMacTestProject } from "../../server/src/e2e/create-mac-test.ts";

const run = promisify(execFile);
async function waitFor(done: () => boolean, details: () => string) {
  for (let i = 0; i < 100; ++i) {
    if (done()) return;
    await delay(100);
  }
  throw Error("Timed out waiting for fixture. " + details());
}

// Only the helper's PID receives events. There is no global mouse movement or
// coordinate lookup outside our disposable app. The drawing area has no AX label.
const fixture = String.raw`
import Cocoa
final class Canvas: NSView {
  let result = NSTextField(labelWithString: "Ready")
  var stage = 0
  override var isFlipped: Bool { true }
  override func mouseDown(with event: NSEvent) {
    let point = convert(event.locationInWindow, from: nil)
    if stage == 0 && point.x == 40 && point.y == 120 { stage = 1 }
    else if stage == 2 && point.x == 120 && point.y == 120 { stage = 3 }
    else { stage = -1 }
  }
  override func mouseDragged(with event: NSEvent) {
    let point = convert(event.locationInWindow, from: nil)
    if stage == 3 && point.x == 180 && point.y == 200 { stage = 4 }
  }
  override func mouseUp(with event: NSEvent) {
    let point = convert(event.locationInWindow, from: nil)
    if stage == 1 { stage = 2 }
    else if stage == 4 && point.x == 300 && point.y == 120 { result.stringValue = "Drew a curve" }
  }
}
let app = NSApplication.shared
app.setActivationPolicy(.regular)
final class CanvasWindow: NSWindow {
  override var canBecomeKey: Bool { true }
  override var canBecomeMain: Bool { true }
}
let window = CanvasWindow(contentRect: NSRect(x: 0, y: 0, width: 420, height: 300), styleMask: [.borderless], backing: .buffered, defer: false)
let canvas = Canvas(frame: window.contentView!.bounds)
canvas.result.frame = NSRect(x: 16, y: 20, width: 300, height: 30)
canvas.addSubview(canvas.result)
window.contentView = canvas
window.center()
window.makeKeyAndOrderFront(nil)
app.activate(ignoringOtherApps: true)
print("READY")
fflush(stdout)
app.run()
`;

const draw = String.raw`
import Cocoa
let pid = pid_t(CommandLine.arguments[1])!
let root = URL(fileURLWithPath:CommandLine.arguments[2]).resolvingSymlinksInPath()
let ax = AXUIElementCreateApplication(pid)
var value: CFTypeRef?
guard AXUIElementCopyAttributeValue(ax, "AXWindows" as CFString, &value) == .success,
  let windows = value as? [AXUIElement], windows.count == 1,
  AXUIElementCopyAttributeValue(windows[0], "AXPosition" as CFString, &value) == .success
else { exit(1) }
var origin = CGPoint.zero
guard AXValueGetValue(value as! AXValue, .cgPoint, &origin) else { exit(1) }
func post(_ type: CGEventType, _ x: CGFloat, _ y: CGFloat) {
  guard let live = NSRunningApplication(processIdentifier: pid), !live.isTerminated,
    live.bundleURL?.resolvingSymlinksInPath().path == root.path
  else { exit(2) }
  let point = CGPoint(x:origin.x+x,y:origin.y+y)
  let event = CGEvent(mouseEventSource:nil,mouseType:type,mouseCursorPosition:point,mouseButton:.left)!
  event.flags = []
  event.setIntegerValueField(.mouseEventClickState,value:1)
  event.postToPid(pid)
  usleep(75000)
}
post(.leftMouseDown,40,120)
post(.leftMouseUp,40,120)
post(.leftMouseDown,120,120)
post(.leftMouseDragged,180,200)
post(.leftMouseDragged,240,200)
post(.leftMouseUp,300,120)
`;

test(
  "capture and replay a canvas click and curved drag in a disposable native app",
  {
    skip: process.platform !== "darwin" || process.env.RELAY_TEST_CAPTURE !== "1",
    timeout: 120_000,
  },
  async () => {
    const dir = await mkdtemp("/private/tmp/relay-gesture-");
    const app = join(dir, "Gesture.app");
    const project = join(dir, "project");
    const recorder = join(dir, "recorder");
    const binary = join(app, "Contents/MacOS/Gesture");
    const processes: ChildProcess[] = [];
    try {
      await mkdir(join(app, "Contents/MacOS"), { recursive: true });
      await writeFile(
        join(app, "Contents/Info.plist"),
        `<plist version="1.0"><dict>
        <key>CFBundleIdentifier</key><string>dev.relay.gesture-fixture</string>
        <key>CFBundleExecutable</key><string>Gesture</string>
        <key>CFBundlePackageType</key><string>APPL</string>
        </dict></plist>`,
      );
      await writeFile(join(dir, "fixture.swift"), fixture);
      await writeFile(join(dir, "draw.swift"), draw);
      const source = fileURLToPath(
        new URL("../../desktop/native/DesktopRecorder.swift", import.meta.url),
      );
      await Promise.all([
        run("/usr/bin/swiftc", [source, "-o", recorder]),
        run("/usr/bin/swiftc", [join(dir, "fixture.swift"), "-o", binary]),
      ]);
      const fixtureApp = spawn(binary);
      processes.push(fixtureApp);
      let ready = "";
      fixtureApp.stdout.on("data", (b) => (ready += b));
      await waitFor(
        () => ready.includes("READY"),
        () => ready,
      );
      const capture = spawn(recorder, [app, "--app-directed"]);
      processes.push(capture);
      let log = "";
      capture.stdout.on("data", (b) => (log += b));
      await waitFor(
        () => log.includes("\n"),
        () => log,
      );
      await run("/usr/bin/swift", [join(dir, "draw.swift"), String(fixtureApp.pid), app]);
      await waitFor(
        () => log.trim().split("\n").length >= 3,
        () => log,
      );
      fixtureApp.kill("SIGKILL");
      await waitFor(
        () => capture.exitCode !== null,
        () => log,
      );
      const steps: DesktopStep[] = [];
      for (const line of log.trim().split("\n")) {
        const event = desktopEventSchema.parse(JSON.parse(line));
        if (event.kind === "step") {
          assert(event.step.kind === "click" || event.step.kind === "drag", log);
          steps.push(event.step);
        }
      }
      const size = { width: 420, height: 300 };
      assert.deepEqual(steps, [
        { kind: "click", target: { by: "point", x: 40, y: 120, ...size } },
        {
          kind: "drag",
          ...size,
          path: [
            { x: 120, y: 120 },
            { x: 180, y: 200 },
            { x: 240, y: 200 },
            { x: 300, y: 120 },
          ],
        },
      ]);
      await createMacTestProject(project, {
        app,
        physicalInput: true,
        role: "text",
        label: "Drew a curve",
        steps,
      });
      const replay = () =>
        run(join(project, "node_modules/.bin/e2e"), ["run"], {
          cwd: project,
          env: { ...process.env, E2E_TELEMETRY_DISABLED: "1" },
          timeout: 45000,
        });
      await replay().catch((err) => {
        throw Error(err.stdout + " " + err.stderr);
      });
      const report = JSON.parse(
        await readFile(join(project, ".relay/upstream/report.json"), "utf8"),
      );
      assert.equal(report.run.status, "passed");
      const path = join(project, "tests/launch.e2e.ts");
      await writeFile(path, (await readFile(path, "utf8")).replace('"width":420', '"width":430'));
      await assert.rejects(replay(), (err: Error & { stdout: string; stderr: string }) => {
        assert.match(err.stdout + err.stderr, /Recheck the recorded points/);
        return true;
      });
    } finally {
      for (const child of processes)
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await rm(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  },
);
