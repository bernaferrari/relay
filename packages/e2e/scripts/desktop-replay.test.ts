import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
import { mkdtemp, mkdir, rm, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createMacTestProject } from "../../server/src/e2e/create-mac-test.ts";

// Opt-in macOS acceptance. Exercise real AX and the installed runner without a
// debug pipe, credentials, a network or an application-specific driver.
test(
  "recorded actions and independent scoped answers in a disposable desktop app",
  { skip: process.platform !== "darwin", timeout: 90000 },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "relay-desktop-check-"));
    const app = join(dir, "Demo.app");
    const project = join(dir, "project");
    try {
      const binary = join(app, "Contents/MacOS");
      await mkdir(binary, { recursive: true });
      const electron = createRequire(new URL("../../desktop/package.json", import.meta.url))(
        "electron",
      );
      await writeFile(
        join(app, "Contents/Info.plist"),
        `<plist version="1.0"><dict>
   <key>CFBundleIdentifier</key><string>dev.relay.fixture</string>
   <key>CFBundleExecutable</key><string>Fixture</string>
   <key>CFBundlePackageType</key><string>APPL</string>
   </dict></plist>`,
      );
      const entry = join(dir, "fixture.cjs");
      const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
      await writeFile(
        join(binary, "Fixture"),
        `#!/bin/sh
exec ${quote(electron)} ${quote(entry)} "$@"
`,
        { mode: 0o700 },
      );
      await writeFile(
        entry,
        `const {app,BrowserWindow}=require('electron');
   app.whenReady().then(async()=>{
     global.win = new BrowserWindow({width:600,height:400});
     await win.loadFile(${JSON.stringify(join(dir, "view.html"))});
   });`,
      );
      await writeFile(
        join(dir, "view.html"),
        `<html lang="en"><body>
    <p>Approved</p>
    <button onclick="this.remove(); document.getElementById('form').hidden=false">Start</button>
    <div id="form" hidden>
      <textarea aria-label="Request"></textarea>
      <button onclick="submitOnce()">Submit</button>
      <div role="group" aria-label="Receipt"><p>Waiting</p></div>
    </div>
    <script>
      let count=0;
      function submitOnce(){
        const text=document.querySelector('textarea').value;
        document.querySelector('[role=group]').innerHTML='<p>'+text+'</p><p>'+((++count===1 && text==='Review Approved')?'Approved':'Rejected')+'</p>';
      }
    </script></body></html>`,
      );
      await createMacTestProject(project, {
        app,
        isolatedProfile: true,
        title: "Record a request",
        role: "text",
        label: "Approved",
        scope: "Receipt",
        steps: [
          { kind: "click", target: { by: "button", label: "Start" } },
          { kind: "check", role: "button", label: "Start", state: "hidden" },
          { kind: "check", role: "text", label: "Approved", scope: "Receipt", state: "hidden" },
          { kind: "click", target: { by: "textbox", label: "Request" } },
          { kind: "input", text: "Review Approved" },
          { kind: "click", target: { by: "button", label: "Submit" } },
          { kind: "check", role: "text", label: "Review Approved", scope: "Receipt" },
        ],
      });
      await promisify(execFile)(join(project, "node_modules/.bin/e2e"), ["run"], {
        cwd: project,
        env: { ...process.env, E2E_TELEMETRY_DISABLED: "1" },
        timeout: 80000,
      }).catch((err) => {
        throw Error(err.stdout + " " + err.stderr);
      });
      const report = JSON.parse(
        await readFile(join(project, ".relay/upstream/report.json"), "utf8"),
      );
      assert.equal(report.run.status, "passed");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
