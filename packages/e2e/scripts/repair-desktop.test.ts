import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { fingerprint } from "../src/fleet-plan.js";
import { createMacTestProject } from "../../server/src/e2e/create-mac-test.ts";

async function fixture(dir: string) {
  const app = join(dir, "Picker.app");
  const bin = join(app, "Contents/MacOS");
  await mkdir(bin, { recursive: true });
  await writeFile(
    join(app, "Contents/Info.plist"),
    `<plist version="1.0"><dict>
    <key>CFBundleIdentifier</key><string>dev.relay.repairfixture</string>
    <key>CFBundleExecutable</key><string>Picker</string>
    <key>CFBundlePackageType</key><string>APPL</string>
  </dict></plist>`,
  );
  const electron = createRequire(new URL("../../desktop/package.json", import.meta.url))(
    "electron",
  );
  const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
  const entry = join(bin, "index.cjs");
  await writeFile(
    join(bin, "Picker"),
    `#!/bin/sh
exec ${quote(electron)} ${quote(entry)} "$@"
`,
    { mode: 0o700 },
  );
  await writeFile(
    entry,
    `const {app,BrowserWindow}=require("electron");
  app.whenReady().then(async()=>{
    global.win = new BrowserWindow({width:500,height:360});
    await win.loadFile(require("node:path").join(__dirname,"main.html"));
  });`,
  );
  await writeFile(
    join(bin, "main.html"),
    `<html lang="en"><body>
    <button onclick="document.querySelector('p').textContent='Ready'">Begin</button>
    <p>Waiting</p></body></html>`,
  );
  const project = join(dir, "project");
  await createMacTestProject(project, {
    app,
    isolatedProfile: true,
    title: "Start picker",
    role: "text",
    label: "Ready",
    steps: [{ kind: "click", target: { by: "button", label: "Beginn" } }],
  });
  const config = join(project, "e2e.config.ts");
  await writeFile(
    config,
    (await readFile(config, "utf8")).replace(
      "timeout: 480000,",
      "timeout: 480000, actionTimeout: 10000,",
    ),
  );
  return { app, project };
}

test(
  "verify a selector change against a fresh disposable desktop app",
  {
    skip: process.platform !== "darwin",
    timeout: 420000,
  },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "relay-repair-"));
    try {
      const { app, project } = await fixture(dir);
      const cli = async (script: string, ...args: string[]) => {
        const { stdout } = await promisify(execFile)(
          process.execPath,
          ["--import", "tsx", join(import.meta.dirname, script + ".ts"), ...args],
          {
            timeout: 180000,
            env: { ...process.env, HOME: dir, E2E_TELEMETRY_DISABLED: "1" },
          },
        );
        return JSON.parse(stdout);
      };
      const cycle = async (run: string, project: string) => {
        const options = [
          "--run",
          run,
          "--project",
          project,
          "--target",
          "macOS",
          "--artifact",
          app,
          "--trust-project",
        ];
        await cli("fleet", "plan", ...options);
        return cli("fleet", "work", ...options);
      };
      const failed = join(dir, "failed");
      const passed = join(dir, "passed");
      await assert.rejects(cycle(failed, project), { code: 1 });
      const findings = join(dir, "findings.json");
      await assert.rejects(cli("investigate", "--run", failed, "--out", findings), { code: 1 });
      const [issue] = JSON.parse(await readFile(findings, "utf8")).groups;
      assert.equal(issue.kind, "selector");
      const id = issue.cases[0].id;
      const manual = join(dir, "manual.json");
      const proposal = join(dir, "proposal.json");
      const options = ["--run", failed, "--project", project];
      await cli(
        "repair",
        "propose",
        ...options,
        "--case",
        id,
        "--replacement",
        "Begin",
        "--out",
        manual,
      );
      const controls = join(dir, "controls.json");
      await writeFile(
        controls,
        JSON.stringify([
          { role: "button", name: "Begin" },
          { role: "button", name: "Cancel" },
        ]),
      );
      const { digest } = JSON.parse(await readFile(join(failed, "plan.json"), "utf8"));
      const suggest = (hash: string, planDigest: string = digest) =>
        cli(
          "repair",
          "suggest",
          ...options,
          "--case-hash",
          hash,
          "--plan-digest",
          planDigest,
          "--candidates",
          controls,
          "--out",
          proposal,
        );
      await assert.rejects(suggest(id), { code: 3 });
      await assert.rejects(suggest(fingerprint(id), fingerprint("unrelated plan")), { code: 3 });
      const suggestion = await suggest(fingerprint(id));
      assert.equal(suggestion.status, "suggested");
      assert.equal(suggestion.caseHash, fingerprint(id));
      assert.doesNotMatch(JSON.stringify(suggestion), /Begin|Cancel/);
      assert.equal(await readFile(manual, "utf8"), await readFile(proposal, "utf8"));
      const candidate = join(dir, "candidate");
      await cli("repair", "stage", ...options, "--proposal", proposal, "--out", candidate);
      const file = "tests/launch.e2e.ts";
      const body = await readFile(join(project, file), "utf8");
      const revised = await readFile(join(candidate, file), "utf8");
      assert.match(body, /"Beginn",/);
      assert.equal(revised, body.replace('"Beginn",', '"Begin",'));
      await cycle(passed, candidate);
      const verify = () =>
        cli(
          "repair",
          "verify",
          "--run",
          failed,
          "--project",
          candidate,
          "--proposal",
          proposal,
          "--after",
          passed,
        );
      const verified = await verify();
      assert.equal(verified.status, "verified");
      assert.equal(verified.assertions, 1);
      await writeFile(join(candidate, file), revised.replace('"Ready"', '"Waiting"'));
      await assert.rejects(verify(), { code: 3 });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
