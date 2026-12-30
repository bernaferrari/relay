import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import type { Report } from "e2e";
import { embeddedDesktop } from "../../desktop/engine.ts";
import { pinnedE2EProject } from "../../src/project.ts";
import { captureEnabled, withEvidence } from "./capture.ts";

test("window evidence needs explicit opt-in from this project or command", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "relay-window-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const pin = join(dir, "capture");
  assert.equal(captureEnabled(undefined, pin), false);
  assert.equal(captureEnabled("1", pin), true);
  assert.equal(captureEnabled(undefined, pin, "1"), true);
  assert.equal(captureEnabled(undefined, pin, "false"), false);
  assert.throws(() => captureEnabled("0", pin, "1"), /RELAY_IDE_CAPTURE/);
  await writeFile(pin, "desktop");
  assert.equal(captureEnabled(undefined, pin), false);
  await writeFile(pin, "window\n");
  assert.equal(captureEnabled(undefined, pin), true);
  assert.equal(captureEnabled("0", pin), false);
  const link = join(dir, "link");
  await symlink(pin, link);
  assert.equal(captureEnabled(undefined, link), false);
  assert.equal(embeddedDesktop({ attach: "interact" }).artifacts, undefined);
  assert.equal(
    typeof embeddedDesktop({ attach: "interact", capture: "window" }).artifacts?.screenshot,
    "function",
  );
});

test("each visit captures its own evidence after the action and check", async () => {
  const events: string[] = [];
  const app = {
    async screenshot(name?: string) {
      events.push("capture " + name);
      return "frame.png";
    },
  };
  const action = async () => {
    events.push("action", "check");
  };
  await withEvidence("draft", action, app);
  await withEvidence("draft", action, app);
  assert.deepEqual(events, [
    "action",
    "check",
    "capture draft",
    "action",
    "check",
    "capture draft",
  ]);
});

test("a missing image fails the requested capture without replacing an earlier assertion failure", async () => {
  const original = Error("The project did not open.");
  const unavailable = Error("Window unavailable.");
  let calls = 0;
  let captures = 0;
  const app = {
    async screenshot(): Promise<string> {
      captures++;
      throw unavailable;
    },
  };
  await assert.rejects(
    withEvidence(
      "draft",
      async () => {
        calls++;
        throw original;
      },
      app,
    ),
    (err) => err === original,
  );
  await assert.rejects(
    withEvidence(
      "draft",
      async () => {
        calls++;
      },
      app,
    ),
    (err) => err === unavailable,
  );
  assert.equal(calls, 2);
  assert.equal(captures, 2);
});

test("the pinned reporter links repeated steps and a failing step to distinct pictures", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "relay-frame-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await symlink(join(import.meta.dirname, "../../node_modules"), join(root, "node_modules"), "dir");
  await mkdir(join(root, "tests"));
  await writeFile(join(root, "package.json"), '{"type":"module"}');
  // This engine has no app, input, screen or network access. Only its
  // artifact backend and the normal runner step machinery are exercised.
  await writeFile(
    join(root, "e2e.config.ts"),
    `
    import { defineEngine } from "e2e/engine";
    import { writeFile } from "node:fs/promises";
    import { join } from "node:path";
    let dir, index = 0;
    const engine = defineEngine({
      name: "fixture", version:"1.0.0", spiVersion:1, platform:"macos",
      async startAttempt({ artifactsDir }) { dir = artifactsDir; },
      artifacts: { async screenshot() {
        const file = ++index + ".png";
        await writeFile(join(dir, file), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAACklEQVR4AWPAAAAAEgABKPhxBgAAAABJRU5ErkJggg==", "base64"));
        return file;
      } },
    });
    export default { targets: [{ name:"fixture", engine, app:{ bundleId:"fixture.only" } }], retries:0, cache:"off", output:"out" };
  `,
  );
  await writeFile(
    join(root, "tests", "fixture.e2e.ts"),
    `
    import { test } from "@e2e-dev/desktop";
    import { step } from ${JSON.stringify(join(import.meta.dirname, "ui.ts"))};
    test("fixture", async ({ app }) => {
      await step("draft", async () => {}, app);
      await step("draft", async () => { throw Error("expected failure"); }, app);
    });
  `,
  );
  const { executable } = await pinnedE2EProject(root);
  await assert.rejects(
    promisify(execFile)(process.execPath, [executable, "run"], {
      cwd: root,
      env: { ...process.env, E2E_TELEMETRY_DISABLED: "1", RELAY_IDE_CAPTURE: "1" },
      timeout: 30000,
    }),
  );
  const report: Report = JSON.parse(await readFile(join(root, "out", "report.json"), "utf8"));
  const { steps, artifacts } = report.run.results[0].attempts[0];
  assert.deepEqual(
    steps.map((step) => [step.api, step.status, step.parent]),
    [
      ["test.step", "passed", undefined],
      ["app.screenshot", "passed", 0],
      ["test.step", "failed", undefined],
      ["app.screenshot", "passed", 2],
    ],
  );
  const shots = steps.filter((step) => step.api === "app.screenshot");
  assert.deepEqual(
    shots.map((step) => step.label),
    ["draft", "draft"],
  );
  const ids = shots.flatMap((step) => step.artifacts);
  assert.equal(new Set(ids).size, 2);
  assert.equal(artifacts.filter((a) => a.kind === "screenshot" && ids.includes(a.id)).length, 2);
});

test("background control cannot launch an app, use physical input or retain a potentially frozen window", () => {
  assert.throws(() => embeddedDesktop({ background: true }), /attached app/);
  assert.throws(
    () => embeddedDesktop({ background: true, attach: "interact", physicalInput: true }),
    /physical input/,
  );
  assert.throws(
    () => embeddedDesktop({ background: true, attach: "interact", capture: "window" }),
    /stale/,
  );
});
