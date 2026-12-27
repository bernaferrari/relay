import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { mkdtemp, mkdir, writeFile, readFile, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import {
  findWorkspaceRoot,
  readPersistedRun,
  captureReviewQueueForRun,
  reviewPersistedCapture,
  runsRoot,
  exportTracePack,
  replayInputFromPersistedRun,
  buildRunVerdict,
} from "@relay/core";
import { currentE2ERunnerVersion, e2eOperationOutputSchemas } from "@relay/protocol";
import { createE2EProjectService } from "./e2e-project-service.js";

const wait = async (
  service: ReturnType<typeof createE2EProjectService>,
  id: string,
  // Includes a cold upstream Node worker and browser launch on shared CI hosts.
  timeout = 100_000,
) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const execution = await service.execution(id);
    if (!["running", "importing"].includes(execution.status)) return execution;
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error("Upstream execution did not finish");
};

test(
  "trusted upstream project runs unchanged, retains review after restart, repairs, and recovers without actions",
  { timeout: 240_000 },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "relay-e2e-project-"));
    const path = join(dir, "project"),
      state = join(dir, "state");
    let defect = true,
      actions = 0;
    const app = createServer((_req, res) => {
      actions++;
      res.setHeader("content-type", "text/html");
      res.end(
        `<h1>Account settings</h1><p role="status">${defect ? "broken" : "ready"}</p><button onclick="setTimeout(()=>document.querySelector('[role=status]').textContent='saved',200)">Save</button>`,
      );
    });
    await new Promise<void>((done) => app.listen(0, "127.0.0.1", done));
    try {
      const address = app.address();
      assert(address && typeof address !== "string");
      await mkdir(join(path, "tests"), { recursive: true });
      await symlink(
        resolve(findWorkspaceRoot(), "packages/e2e/node_modules"),
        join(path, "node_modules"),
        "dir",
      );
      await writeFile(join(path, "package.json"), JSON.stringify({ type: "module" }));
      const source = `import {test,expect} from 'e2e';
test('settings',async({app,screen})=>{await app.open();await app.screenshot('Settings');await expect(screen.getByRole('status')).toContainText('ready')});
test('delayed save',async({app,screen})=>{await app.open();await screen.getByRole('button',{name:'Save'}).click();await expect(screen.getByRole('status')).toContainText('saved');await app.screenshot('Saved')});`;
      await writeFile(join(path, "tests/settings.e2e.ts"), source);
      await writeFile(
        join(path, "e2e.config.ts"),
        `import {web} from '@e2e-dev/web';export default {targets:[{name:'web',engine:web(),app:{url:'http://127.0.0.1:${address.port}'}}],tests:'tests/*.e2e.ts',workers:1,cache:'off',assertionTimeout:700,reporters:['json']}`,
      );
      await writeFile(
        join(path, "relay.evidence.json"),
        JSON.stringify({
          obligations: [
            {
              id: "settings",
              testId: "tests/settings.e2e.ts::settings",
              targetId: "web",
              stepLabel: "Settings",
            },
            {
              id: "saved",
              testId: "tests/settings.e2e.ts::delayed%20save",
              targetId: "web",
              stepLabel: "Saved",
            },
            {
              id: "missing",
              testId: "tests/settings.e2e.ts::settings",
              targetId: "web",
              stepLabel: "Missing",
            },
          ],
        }),
      );
      const service = createE2EProjectService(state),
        scope = { projectId: "local", ownerId: "local-human" };
      await assert.rejects(service.open(path, "untrusted"), /trust/i);
      const project = await service.open(path, "trusted-project");
      assert.equal(project.version, currentE2ERunnerVersion);
      assert.deepEqual(e2eOperationOutputSchemas["e2e.project.open"].parse({ project }), {
        project,
      });
      const legacy = { ...project, version: "0.20.0" as const };
      assert.deepEqual(
        e2eOperationOutputSchemas["e2e.project.list"].parse({ projects: [legacy], executions: [] }),
        { projects: [legacy], executions: [] },
      );
      assert.throws(() =>
        e2eOperationOutputSchemas["e2e.project.list"].parse({
          projects: [{ ...project, version: "99.0.0" }],
          executions: [],
        }),
      );
      assert.equal(project.tests.length, 2);
      assert.equal((await service.source(project.id, project.tests[0]!.file)).text, source);
      await assert.rejects(service.source(project.id, "../package.json"), /Source/);
      const admissions = await Promise.allSettled([
        service.run(project.id, undefined, scope),
        service.run(project.id, undefined, scope),
      ]);
      assert.equal(
        admissions.filter((result) => result.status === "fulfilled").length,
        1,
        "simultaneous requests admit only one upstream execution",
      );
      const admitted = admissions.find((result) => result.status === "fulfilled");
      assert(admitted?.status === "fulfilled");
      const started = admitted.value;
      const first = await wait(service, started.id);
      assert.equal(first.upstreamStatus, "failed", JSON.stringify(first));
      assert.equal(first.status, "import-incomplete");
      assert.equal(first.requiredCaptures, 3);
      assert.equal(first.availableCaptures, 2);
      assert.equal(first.pendingReview, 2);
      assert.equal(first.runIds.length, 2);
      const run = await readPersistedRun(first.runIds[0]!);
      assert(run);
      const verdict = buildRunVerdict(run);
      assert.equal(verdict.status, "failed");
      assert(verdict.steps.some((step) => step.status === "failed"));
      assert.equal(run.evidence?.channels.screenshot.entries, run.frames.length);
      assert.equal(run.frames[0]?.mime, "image/png");
      assert.throws(() => replayInputFromPersistedRun(run), /e2e project/);
      const queue = captureReviewQueueForRun(run);
      const image = queue.items.find((item) => item.framePath);
      assert(image);
      // A fixture human explicitly reviews the retained image. Agents cannot approve it.
      await assert.rejects(
        reviewPersistedCapture(runsRoot(), run, {
          captureId: image.captureId,
          action: "accept",
          actor: { id: "agent", kind: "agent" },
        }),
        /human/i,
      );
      await reviewPersistedCapture(runsRoot(), run, {
        captureId: image.captureId,
        action: "accept",
        actor: { id: "reviewer-fixture", kind: "human" },
        imageSha256: image.imageSha256,
      });
      const restarted = createE2EProjectService(state);
      assert.equal((await restarted.execution(first.id)).accepted, 1);
      const actionCount = actions;
      const executionRecord = JSON.parse(
        await readFile(join(state, "executions", first.id, "execution.json"), "utf8"),
      );
      const importedDirectories = await import("node:fs/promises").then((fs) =>
        fs.readdir(executionRecord.evidence),
      );
      const evidenceDirectory = join(
        executionRecord.evidence,
        importedDirectories.find((id) => /^[a-f0-9]{64}$/.test(id))!,
      );
      await rm(join(evidenceDirectory, "artifacts"), { recursive: true, force: true });
      await restarted.retryImport(first.id, scope);
      assert.equal(actions, actionCount, "recovery must not execute any app actions");
      assert.equal((await restarted.execution(first.id)).accepted, 1);
      await rm(executionRecord.output, { recursive: true, force: true });
      await restarted.retryImport(first.id, scope);
      assert.equal(actions, actionCount, "retained-report recovery must also avoid app actions");
      assert.equal((await restarted.execution(first.id)).accepted, 1);
      await assert.rejects(
        restarted.retryImport(first.id, { projectId: "other", ownerId: "other" }),
        /workspace/,
      );
      const persisted = await readPersistedRun(run.id);
      assert(persisted);
      const pack = await exportTracePack(persisted);
      assert(
        pack.objects.some((object) => object.path === "files/provenance/upstream-report.json"),
        "shared evidence includes the original report",
      );
      defect = false;
      const repaired = await wait(
        restarted,
        (await restarted.run(project.id, undefined, scope)).id,
      );
      assert.equal(repaired.upstreamStatus, "passed");
      assert.equal(
        repaired.status,
        "import-incomplete",
        "a missing checkpoint remains missing after execution passes",
      );
      assert.equal(
        await readFile(join(path, "tests/settings.e2e.ts"), "utf8"),
        source,
        "repair keeps the criterion unchanged",
      );
      const hash = createHash("sha256").update(source).digest("hex");
      console.log(
        JSON.stringify({
          sourceSha256: hash,
          failed: first.upstreamStatus,
          repaired: repaired.upstreamStatus,
          required: 3,
          available: 2,
          reviewSurvivedRestart: true,
          recoveredWithoutActions: true,
        }),
      );
    } finally {
      await new Promise<void>((done, reject) =>
        app.close((error) => (error ? reject(error) : done())),
      );
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test("mixed projects collect every engine and run only the chosen target", async () => {
  const dir = await mkdtemp(join(tmpdir(), "relay-e2e-mixed-"));
  try {
    await symlink(
      resolve(findWorkspaceRoot(), "packages/e2e/node_modules"),
      join(dir, "node_modules"),
      "dir",
    );
    await mkdir(join(dir, "tests"));
    await writeFile(join(dir, "package.json"), JSON.stringify({ type: "module" }));
    await writeFile(
      join(dir, "e2e.config.mts"),
      `
      import { desktop } from "@e2e-dev/desktop";
      import { electron } from "@e2e-dev/electron";
      import { mobile } from "@e2e-dev/mobile";
      import { web } from "@e2e-dev/web";
      export default { cache: "off", workers: 1, targets: [
        { name: "native", engine: desktop(), app: { bundleId: "com.apple.calculator" } },
        { name: "electron", engine: electron({ executablePath: "./fixture" }) },
        { name: "iphone", engine: mobile({ platform: "ios" }), app: { bundleId: "com.example.fixture" } },
        { name: "pixel", engine: mobile({ platform: "android" }), app: { bundleId: "com.example.fixture" } },
        { name: "web", engine: web(), app: { url: "http://127.0.0.1:1" } },
        { name: "api", platform: "api" }
      ] };
    `,
    );
    await writeFile(
      join(dir, "tests/mixed.e2e.ts"),
      `
      import { test, expect } from "e2e";
      test("check target", async () => { expect(1).toBe(1); });
    `,
    );
    const service = createE2EProjectService(join(dir, "state"));
    const project = await service.open(dir, "trusted-project");
    assert.deepEqual(project.tests.map((t) => t.target).sort(), [
      "api",
      "electron",
      "iphone",
      "native",
      "pixel",
      "web",
    ]);
    const selected = project.tests.find((t) => t.target === "api")!;
    const started = await service.run(project.id, selected.id, {
      projectId: "local",
      ownerId: "local-human",
    });
    const result = await wait(service, started.id);
    assert.equal(result.upstreamStatus, "passed", result.logs);
    assert.equal(result.status, "complete", result.error);
    assert.equal(result.runIds.length, 1);
    const run = await readPersistedRun(result.runIds[0]!);
    assert.deepEqual(run?.evidence?.target, {
      kind: "upstream",
      platform: "upstream",
      upstreamPlatform: "api",
      id: "api",
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("serial screenshot requirements match each member even when labels repeat", async () => {
  const dir = await mkdtemp(join(tmpdir(), "relay-e2e-serial-"));
  try {
    await symlink(
      resolve(findWorkspaceRoot(), "packages/e2e/node_modules"),
      join(dir, "node_modules"),
      "dir",
    );
    await mkdir(join(dir, "tests"));
    await writeFile(join(dir, "package.json"), JSON.stringify({ type: "module" }));
    await writeFile(join(dir, "index.html"), "<h1>Ready</h1>");
    await writeFile(
      join(dir, "e2e.config.ts"),
      `
      import { web } from "@e2e-dev/web";
      import { pathToFileURL } from "node:url";
      export default { cache: "off", workers: 1, targets: [
        { name: "web", engine: web(), app: { url: pathToFileURL("index.html").href } }
      ] };
    `,
    );
    await writeFile(
      join(dir, "tests/serial.e2e.ts"),
      `
      import { test, describe } from "e2e";
      describe("flow", {serial:true}, () => {
        test("first", async ({app}) => {await app.open(); await app.screenshot("checkpoint")});
        test("second", async ({app}) => {await app.screenshot("checkpoint")});
      });
    `,
    );
    await writeFile(
      join(dir, "relay.evidence.json"),
      JSON.stringify({
        obligations: ["first", "second"].map((id) => ({
          id,
          testId: `tests/serial.e2e.ts::flow::${id}`,
          targetId: "web",
          stepLabel: "checkpoint",
        })),
      }),
    );
    const service = createE2EProjectService(join(dir, "state"));
    const project = await service.open(dir, "trusted-project");
    const started = await service.run(project.id, undefined, {
      projectId: "local",
      ownerId: "local-human",
    });
    const result = await wait(service, started.id);
    assert.equal(result.upstreamStatus, "passed", result.logs);
    assert.equal(result.status, "complete", result.error);
    assert.equal(result.availableCaptures, 2);
    assert.equal(result.pendingReview, 2);
    assert.equal(result.runIds.length, 1);
    const run = await readPersistedRun(result.runIds[0]!);
    assert(run);
    assert.equal(new Set(run.frames.map((frame) => frame.stepId)).size, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("creates and discovers editable native Mac tests without opening or overwriting anything else", async () => {
  const dir = await mkdtemp(join(tmpdir(), "relay-e2e-starter-"));
  try {
    const service = createE2EProjectService(join(dir, "state"));
    const path = join(dir, "calculator");
    const input = {
      app: "com.apple.calculator",
      role: "button" as const,
      label: '7");throw new Error("oops',
    };
    await assert.rejects(service.open(path, "untrusted", undefined, input), /trust/i);
    await assert.rejects(
      service.open("relative", "trusted-project", undefined, input),
      /absolute/i,
    );
    await assert.rejects(
      service.open(path, "trusted-project", undefined, { ...input, app: "-invalid" }),
    );
    const project = await service.open(path, "trusted-project", undefined, input);
    assert.equal(project.tests.length, 1);
    assert.equal(project.tests[0]?.title, `Shows ${input.label} on launch`);
    assert.equal(project.tests[0]?.target, "macOS");
    const original = await service.source(project.id, "tests/launch.e2e.ts");
    assert(original.text.includes(JSON.stringify(input.label)));
    await assert.rejects(
      service.open(path, "trusted-project", undefined, input),
      /already exists/i,
    );
    assert.deepEqual(await service.source(project.id, "tests/launch.e2e.ts"), original);
    assert.deepEqual((await service.list()).executions, []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("distinguishes an unfinished browser sign-in from a broken signed-in UI in a mixed E2E suite", async () => {
  const dir = await mkdtemp(join(tmpdir(), "relay-e2e-login-"));
  const app = createServer((_req, res) => {
    res.setHeader("content-type", "text/html");
    res.end('<button onclick="this.remove()">Log In</button>');
  });
  await new Promise<void>((done) => app.listen(0, "127.0.0.1", done));
  try {
    const address = app.address();
    assert(address && typeof address !== "string");
    const path = join(dir, "project");
    const workspace = resolve(findWorkspaceRoot(), "packages/e2e");
    await mkdir(join(path, "tests"), { recursive: true });
    await symlink(join(workspace, "node_modules"), join(path, "node_modules"), "dir");
    await writeFile(join(path, "package.json"), JSON.stringify({ type: "module" }));
    await writeFile(
      join(path, "e2e.config.ts"),
      `import {web} from '@e2e-dev/web';export default {targets:[{name:'web',engine:web(),app:{url:'http://127.0.0.1:${address.port}'}}],workers:1,cache:'off',retries:0}`,
    );
    await writeFile(
      join(path, "tests/login.e2e.ts"),
      `import {test} from 'e2e';
import {waitForDesktopSession} from ${JSON.stringify(join(workspace, "examples/cursor-fresh-live/browser-sign-in.ts"))};
test('sign-in pending', async ({app, screen}) => {
  await app.open();
  await test.step("Wait for the browser", async () => waitForDesktopSession(screen, 500));
});
test('chat missing', async ({app, screen}) => {
  await app.open();
  await screen.getByRole("button", "Log In").click();
  await waitForDesktopSession(screen, 500);
});`,
    );
    const service = createE2EProjectService(join(dir, "state"));
    const project = await service.open(path, "trusted-project");
    const scope = { projectId: "local", ownerId: "local-human" };
    const mixed = await wait(
      service,
      (await service.run(project.id, undefined, scope)).id,
      100_000,
    );
    assert.equal(mixed.upstreamStatus, "error", JSON.stringify(mixed));
    const blocked = mixed.results?.find((result) => result.title.includes("sign-in pending"));
    assert.equal(blocked?.status, "blocked", JSON.stringify(mixed));
    assert.match(blocked?.blockedReason ?? "", /^Sign-in required\. .*still signed out/);
    assert.equal(
      mixed.results?.find((result) => result.title.includes("chat missing"))?.status,
      "failed",
    );
    const run = await readPersistedRun(blocked!.runId);
    assert(run);
    assert.equal(buildRunVerdict(run).status, "blocked");
    const only = await wait(
      service,
      (await service.run(project.id, project.tests[0]!.id, scope)).id,
      100_000,
    );
    assert.equal(only.upstreamStatus, "blocked", JSON.stringify(only));
    assert.equal(only.results?.length, 1);
    const repeated = await readPersistedRun(only.runIds[0]!);
    assert.match(run.action, /^e2e:[a-f0-9]{32}:[a-f0-9]{32}$/);
    assert.equal(repeated?.action, run.action);
  } finally {
    app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("discovers the reviewed desktop chat with its isolated driver without signing in or sending", async () => {
  const dir = await mkdtemp(join(tmpdir(), "relay-reviewed-chat-"));
  try {
    const service = createE2EProjectService(join(dir, "state"));
    const root = join(dir, "scratch");
    const project = await service.open(root, "trusted-project", undefined, {
      app: "/Applications/Cursor.app",
      role: "text",
      label: "RELAY_OK_TEST",
      steps: [
        { kind: "click", target: { by: "button", label: "Log In" } },
        { kind: "click", target: { by: "button", label: "New Chat" } },
        { kind: "click", target: { by: "textbox", label: "Prompt" } },
        { kind: "input", text: "Reply with RELAY_OK_TEST" },
        { kind: "click", target: { by: "button", label: "Send message" } },
      ],
    });
    assert.equal(project.tests.length, 1);
    assert.equal(project.tests[0]?.target, "macOS");
    assert.match(project.tests[0]!.title, /verify the response/);
    assert.match(await readFile(join(root, "replay.cua.js"), "utf8"), /relayChat.composer/);
    assert.match(await readFile(join(root, "driver", "launch-cua.mjs"), "utf8"), /--user-data-dir/);
    assert.match(await readFile(join(root, "driver", "controls.swift"), "utf8"), /kAXRaiseAction/);
    assert.equal(JSON.parse(await readFile(join(root, "reviewed.json"), "utf8")).steps.length, 5);
    assert.deepEqual((await service.list()).executions, []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
