import assert from "node:assert/strict";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { desktopEventSchema, type DesktopEvent } from "../../protocol/src/desktop-recording.ts";
import { createMacTestProject } from "../../server/src/e2e/create-mac-test.ts";

const run = promisify(execFile);
const desktop = createRequire(new URL("../../desktop/package.json", import.meta.url));
const recorder = join(
  dirname(desktop.resolve("./package.json")),
  "out/recorder/relay-desktop-recorder",
);

async function waitFor(check: () => boolean, message: () => string) {
  for (let i = 0; i < 150; i++) {
    if (check()) return;
    await sleep(100);
  }
  throw Error(message());
}

// Use only PID-directed events, never the user's mouse, keyboard or clipboard.
// Verify the process still belongs to this test before dispatching each event.
const synthetic = String.raw`
import Cocoa
let pid=pid_t(CommandLine.arguments[1])!
let bundle=URL(fileURLWithPath:CommandLine.arguments[2])
let x=Double(CommandLine.arguments[3])!
let y=Double(CommandLine.arguments[4])!
func post(_ e:CGEvent){
  guard let live=NSRunningApplication(processIdentifier:pid), !live.isTerminated,
        live.bundleURL?.resolvingSymlinksInPath().path==bundle.resolvingSymlinksInPath().path else {exit(2)}
  e.flags=[]
  e.postToPid(pid)
  usleep(120000)
}
func click(_ dy:Double){
  for type in [CGEventType.leftMouseDown,.leftMouseUp] {
    let event=CGEvent(mouseEventSource:nil,mouseType:type,mouseCursorPosition:CGPoint(x:x+90,y:y+dy),mouseButton:.left)!
    event.setIntegerValueField(.mouseEventClickState,value:1)
    post(event)
  }
}
click(50)
click(130)
usleep(350000)
for down in [true,false] {post(CGEvent(keyboardEventSource:nil,virtualKey:0,keyDown:down)!)}
click(210)
`;

test(
  "record real desktop events, review a blank input and replay the observed controls",
  {
    skip: process.platform !== "darwin" || process.env.RELAY_TEST_CAPTURE !== "1",
    timeout: 110000,
  },
  async () => {
    const dir = await mkdtemp("/private/tmp/relay-capture-");
    const app = join(dir, "Capture.app");
    const project = join(dir, "project");
    const proc: ChildProcess[] = [];
    try {
      const electron: string = desktop("electron");
      await run("/bin/cp", ["-cR", join(electron, "../../.."), app]);
      const resources = join(app, "Contents/Resources/app");
      await mkdir(resources);
      await writeFile(
        join(resources, "package.json"),
        JSON.stringify({ name: "capture-demo", main: "main.cjs" }),
      );
      await writeFile(
        join(resources, "main.cjs"),
        `
      const {app,BrowserWindow}=require('electron');
      app.whenReady().then(async()=>{
        global.win=new BrowserWindow({x:80,y:170,width:480,height:370,frame:false});
        await win.loadFile(__dirname+"/app.html");
        win.focus();
        const {x,y}=win.getContentBounds();
        console.log("WINDOW "+x+" "+y);
      });`,
      );
      await writeFile(
        join(resources, "app.html"),
        `<style>
      button,textarea{position:absolute;left:20px;width:160px;height:60px;}
      p{position:absolute;top:260px;}
      </style><button style="top:20px" onclick="window.started=true;document.querySelector('textarea').focus()">Start</button>
      <textarea autofocus aria-label="Draft" style="top:100px"></textarea>
      <button style="top:180px" onclick="if(window.started && document.querySelector('textarea').value==='Reviewed') document.querySelector('p').innerText='Complete'">Finish</button>
      <p>Pending</p>`,
      );
      const fixture = spawn(join(app, "Contents/MacOS/Electron"), [
        "--user-data-dir=" + join(dir, "profile"),
        "--force-renderer-accessibility",
      ]);
      proc.push(fixture);
      let output = "";
      fixture.stdout.on("data", (b) => (output += b));
      await waitFor(
        () => /WINDOW (\d+) (\d+)/.test(output),
        () => "Could not start disposable window",
      );
      const [, x, y] = /WINDOW (\d+) (\d+)/.exec(output)!;
      const helper = spawn(recorder, [app, "--app-directed"]);
      proc.push(helper);
      let log = "";
      helper.stdout.on("data", (b) => (log += b));
      await waitFor(
        () => log.includes("\n") || helper.exitCode !== null,
        () => log,
      );
      const events = () =>
        log
          .trim()
          .split("\n")
          .map((row) => desktopEventSchema.parse(JSON.parse(row)));
      assert.deepEqual(events()[0], { kind: "recording", chromium: true });
      const script = join(dir, "click.swift");
      await writeFile(script, synthetic);
      await run("/usr/bin/swift", [script, String(fixture.pid), app, x, y], { timeout: 20000 });
      const steps = () =>
        events().flatMap((e: DesktopEvent) => (e.kind === "step" ? [e.step] : []));
      await waitFor(
        () =>
          steps().some(
            (s) => s.kind === "click" && s.target.by === "button" && s.target.label === "Finish",
          ),
        () => log,
      );
      fixture.kill("SIGKILL");
      await waitFor(
        () => helper.exitCode !== null,
        () => log,
      );
      assert.equal(helper.exitCode, 0);
      const captured = steps();
      // A PID-directed key may lack foreground AX focus. Only in the known
      // fixture, review the single gap before the AX-observed blank input.
      if (captured[2]?.kind === "gap" && captured[3]?.kind === "input") captured.splice(2, 1);
      assert.deepEqual(captured, [
        { kind: "click", target: { by: "button", label: "Start" } },
        { kind: "click", target: { by: "textbox", label: "Draft" } },
        { kind: "input", text: "" },
        { kind: "click", target: { by: "button", label: "Finish" } },
      ]);
      await createMacTestProject(project, {
        app,
        isolatedProfile: true,
        role: "text",
        label: "Complete",
        steps: captured.map((step) => {
          if (step.kind === "gap") throw Error("Unexpected gap");
          return step.kind === "input" ? { ...step, text: "Reviewed" } : step;
        }),
      });
      await run(join(project, "node_modules/.bin/e2e"), ["run"], {
        cwd: project,
        env: { ...process.env, E2E_TELEMETRY_DISABLED: "1" },
        timeout: 50000,
      }).catch((e) => {
        throw Error(e.stdout + " " + e.stderr);
      });
      const report = JSON.parse(
        await readFile(join(project, ".relay/upstream/report.json"), "utf8"),
      );
      assert.equal(report.run.status, "passed");
    } finally {
      for (const child of proc)
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await rm(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  },
);
