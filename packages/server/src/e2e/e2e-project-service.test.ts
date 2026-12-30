import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { mkdtemp, mkdir, writeFile, readFile, readdir, symlink, rm } from "node:fs/promises";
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
import {
  currentE2ERunnerVersion,
  e2eOperationInputSchemas,
  e2eOperationOutputSchemas,
} from "@relay/protocol";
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
test('delayed save',async({app,screen})=>{await app.open();await screen.getByRole('button',{name:'Save'}).click();await expect(screen.getByRole('status')).toContainText('saved');await test.step('Confirm save',async()=>{await app.screenshot('Saved')})});`;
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
      const preview = first.results?.[0]?.steps?.find((step) => step.frameFile);
      assert.equal("frames/" + preview?.frameFile, run.frames[0]?.path);
      const savedRun = await readPersistedRun(first.runIds[1]!);
      assert(savedRun);
      const saved = first.results?.[1]?.steps;
      assert.equal(saved?.length, 1);
      assert.equal(saved?.[0]?.label, "Confirm save");
      assert.deepEqual(
        saved?.[0]?.actions?.map((action) => action.label),
        ["Capture screen"],
      );
      assert.equal(saved?.[0]?.actions?.[0]?.status, "passed");
      assert.equal(typeof saved?.[0]?.actions?.[0]?.durationMs, "number");
      assert.equal("frames/" + saved?.[0]?.frameFile, savedRun.frames[0]?.path);
      assert.equal(
        savedRun.frames.length,
        1,
        "displaying a nested capture must not duplicate evidence",
      );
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
      assert.deepEqual((await restarted.execution(first.id, scope)).results?.[1]?.steps, saved);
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
      const { executions } = e2eOperationOutputSchemas["e2e.project.list"].parse(
        await restarted.list(scope),
      );
      assert.deepEqual(
        executions.map((e) => e.caseHistory?.length),
        [2, 2],
      );
      assert.equal(executions[1]?.latestCases?.length, 0);
      assert.equal(executions[1]?.caseHistory?.[0]?.status, "failed");
      assert.equal(executions[1]?.caseHistory?.[0]?.durationMs, first.results?.[0]?.durationMs);
      assert(!JSON.stringify(executions).includes("frameFile"));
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
      test("check target", async () => {
        await test.step("Open group", async () => { expect(1).toBe(1); });
        await test.step("Read selection", async () => { expect("private-argument").toBe("private-argument"); });
        await test.step("Open group", async () => { expect(1).toBe(1); });
      });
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
    assert.equal(result.selectedCaseId, selected.id);
    assert.equal(result.results?.[0]?.caseId, selected.id);
    assert.equal(result.results?.[0]?.upstreamStatus, "passed");
    const scope = { projectId: "local", ownerId: "local-human" };
    const restarted = createE2EProjectService(join(dir, "state"));
    const { execution } = e2eOperationOutputSchemas["e2e.execution.get"].parse({
      execution: await restarted.execution(started.id, scope),
    });
    const detail = execution.results?.[0];
    assert(detail?.steps && detail.durationMs !== undefined);
    assert.equal(detail.stepsKind, "named");
    assert.deepEqual(detail.mapSteps, []);
    assert.deepEqual(
      detail.steps.map((s) => s.label),
      ["Open group", "Read selection", "Open group"],
    );
    assert(detail.steps.every((s) => s.status === "passed" && s.durationMs !== undefined));
    assert.doesNotMatch(JSON.stringify(detail.steps), /private-argument|mixed\.e2e|locator/);
    for (const other of [
      { ...scope, ownerId: "other" },
      { ...scope, projectId: "other" },
    ]) {
      await assert.rejects(restarted.execution(started.id, other), /workspace or owner/);
      assert.deepEqual((await restarted.list(other)).executions, []);
    }
    const listed = e2eOperationOutputSchemas["e2e.project.list"].parse(await service.list());
    assert.equal(listed.executions[0]?.latestCases?.[0]?.caseId, selected.id);
    assert.equal(listed.executions[0]?.latestCases?.[0]?.status, "succeeded");
    assert.equal(listed.executions[0]?.results, undefined);
    assert.equal(listed.executions[0]?.pendingReview, undefined);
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

test("background and screenshot requests require supported tests and expire after one launch", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "relay-e2e-capture-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await symlink(
    resolve(findWorkspaceRoot(), "packages/e2e/node_modules"),
    join(dir, "node_modules"),
    "dir",
  );
  await mkdir(join(dir, "tests"));
  await writeFile(join(dir, "package.json"), '{"type":"module"}');
  await writeFile(
    join(dir, "e2e.config.ts"),
    'export default {targets:[{name:"api",platform:"api"}],cache:"off",workers:1,retries:0}',
  );
  const script = join(dir, "tests", "capture.e2e.ts");
  const action = `
    import { test } from "e2e";
    import { appendFileSync } from "node:fs";
    test("open", async () => {
      await test.step("Open",async()=>appendFileSync("marker",
        (process.env.RELAY_E2E_CAPTURE_STEPS??"-")+(process.env.RELAY_E2E_BACKGROUND??"-")+"|"));
    });
  `;
  await writeFile(
    script,
    action + 'test("unmapped",async()=>{throw Error("unsupported test ran")});',
  );
  const manifest = join(dir, "relay.map.json");
  const declare = (captureSteps: boolean, background = true) =>
    writeFile(
      manifest,
      JSON.stringify({
        routes: { open: { action: "Open", from: "Home", to: "Open", check: "Opened" } },
        journeys: {
          case: { title: "open", steps: ["open"], background },
          other: { title: "another", steps: ["open"], background: !background },
        },
        captureSteps,
      }),
    );
  await declare(true);
  const service = createE2EProjectService(join(dir, "state"));
  const scope = { projectId: "local", ownerId: "local-human" };
  const project = await service.open(dir, "trusted-project");
  const { id } = project;
  const selected = project.tests.find((test) => test.title === "open")!;
  const unsupported = project.tests.find((test) => test.title === "unmapped")!;
  assert.equal(selected.captureSteps, true);
  assert.equal(unsupported.captureSteps, undefined);
  assert.equal(selected.background, true);
  assert.equal(unsupported.background, undefined);
  const schema = e2eOperationInputSchemas["e2e.project.run"];
  assert.equal(
    schema.safeParse({ projectId: id, captureSteps: true, background: true }).success,
    false,
  );
  await assert.rejects(
    service.run(id, selected.id, scope, { captureSteps: true, background: true }),
    /cannot capture screenshots/,
  );
  for (const setting of [false, "1", 1, null]) {
    assert.equal(schema.safeParse({ projectId: id, captureSteps: setting }).success, false);
    assert.equal(schema.safeParse({ projectId: id, background: setting }).success, false);
  }
  const launch = async (testId?: string, captureSteps?: true, background?: true) => {
    const args = schema.parse({ projectId: id, testId, captureSteps, background });
    const started = await service.run(args.projectId, args.testId, scope, args);
    const result = await wait(service, started.id);
    assert.equal(
      result.launchMode,
      background ? "background" : captureSteps ? "screenshots" : "standard",
    );
    assert.equal(result.upstreamStatus, "passed");
  };
  await assert.rejects(launch(undefined, true), /support step screenshots/);
  await assert.rejects(launch(unsupported.id, true), /support step screenshots/);
  await assert.rejects(launch(undefined, undefined, true), /support background runs/);
  await assert.rejects(launch(unsupported.id, undefined, true), /support background runs/);
  await declare(false);
  await assert.rejects(launch(selected.id, true), /support.*step screenshots/);
  await declare(true, false);
  await assert.rejects(launch(selected.id, undefined, true), /support.*background runs/);
  await declare(true);
  await launch(selected.id, true);
  await launch(selected.id, undefined, true);
  await launch(selected.id);
  await writeFile(script, action);
  await service.refresh(id);
  await writeFile(script, action + 'test("new test",async()=>{throw Error("unexpected run")});');
  await assert.rejects(launch(undefined, undefined, true), /support background runs/);
  await writeFile(script, action);
  await launch(undefined, undefined, true);
  assert.equal(await readFile(join(dir, "marker"), "utf8"), "1-|-1|--|-1|");
  assert.equal((await service.list(scope)).executions.length, 4);
});

test("execution paths keep their launch declarations across edits, restarts and reimports", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "relay-e2e-snapshot-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await symlink(
    resolve(findWorkspaceRoot(), "packages/e2e/node_modules"),
    join(dir, "node_modules"),
    "dir",
  );
  await mkdir(join(dir, "tests"));
  await writeFile(join(dir, "package.json"), '{"type":"module"}');
  await writeFile(
    join(dir, "e2e.config.ts"),
    'export default { targets:[{name:"api",platform:"api"}], cache:"off", workers:1, retries:0 }',
  );
  await writeFile(
    join(dir, "tests/group.e2e.ts"),
    `
    import { test, expect } from "e2e";
    test("cycle", async () => {
      for (const action of ["Open", "Close", "Open"]) {
        await test.step(action, async () => { expect(1).toBe(1); });
      }
    });
    test("unmapped", async () => { expect(1).toBe(1); });
  `,
  );
  const declare = (check: string) =>
    writeFile(
      join(dir, "relay.map.json"),
      JSON.stringify({
        routes: {
          open: { action: "Open", from: "List", to: "Group", check },
          close: { action: "Close", from: "Group", to: "List", check: "Back to list" },
        },
        journeys: { cycle: { title: "cycle", steps: ["open", "close", "open"] } },
      }),
    );
  const state = join(dir, "state");
  const service = createE2EProjectService(state);
  const scope = { projectId: "local", ownerId: "local-human" };
  await declare("At import");
  const project = await service.open(dir, "trusted-project");
  const selected = project.tests.find((test) => test.title === "cycle")!;
  assert.equal(selected.mapSteps?.[0]?.check, "At import");
  await declare("At launch");
  const started = await service.run(project.id, undefined, scope);
  await declare("After launch");
  const result = await wait(service, started.id);
  assert.equal(result.status, "complete", result.error);
  const refreshed = await service.refresh(project.id);
  assert.equal(
    refreshed.tests.find((test) => test.id === selected.id)?.mapSteps?.[0]?.check,
    "After launch",
  );
  const restarted = createE2EProjectService(state);
  const { execution } = e2eOperationOutputSchemas["e2e.execution.get"].parse({
    execution: await restarted.retryImport(result.id, scope),
  });
  const cycle = execution.results?.find((result) => result.caseId === selected.id);
  assert.deepEqual(
    cycle?.mapSteps?.map((step) => step.check),
    ["At launch", "Back to list", "At launch"],
  );
  assert.deepEqual(
    execution.results?.find((result) => result.caseId !== selected.id)?.mapSteps,
    [],
  );
  const listed = e2eOperationOutputSchemas["e2e.project.list"].parse(await restarted.list(scope));
  assert(!JSON.stringify(listed.executions).includes("At launch"));

  const second = await wait(restarted, (await restarted.run(project.id, selected.id, scope)).id);
  assert.equal(second.results?.[0]?.mapSteps?.[0]?.check, "After launch");
  const raw = join(state, "executions", result.id, "execution.json");
  const record = JSON.parse(await readFile(raw, "utf8"));
  const file = join(state, "maps", record.mapDigest + ".json");
  const snapshot = JSON.parse(await readFile(file, "utf8"));
  assert.equal(snapshot.routes.length, 2);
  snapshot.routes[0].check = "Replaced snapshot";
  await writeFile(file, JSON.stringify(snapshot));
  const checkUnbound = async () => {
    const detail = await restarted.execution(result.id, scope);
    const historical = detail.results?.find((result) => result.caseId === selected.id);
    assert.equal(historical?.mapSteps, undefined);
    assert.deepEqual(
      historical?.steps?.map((step) => step.label),
      ["Open", "Close", "Open"],
    );
  };
  await checkUnbound();
  await rm(file);
  await checkUnbound();
  delete record.mapDigest;
  await writeFile(raw, JSON.stringify(record));
  await checkUnbound();
});

test("single-case selection distinguishes nested titles and refuses a group or changed identity before actions", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "relay-e2e-exact-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await symlink(
    resolve(findWorkspaceRoot(), "packages/e2e/node_modules"),
    join(dir, "node_modules"),
    "dir",
  );
  await mkdir(join(dir, "tests"));
  await writeFile(join(dir, "package.json"), JSON.stringify({ type: "module" }));
  await writeFile(
    join(dir, "e2e.config.ts"),
    'export default { targets:[{name:"api",platform:"api"}], cache:"off", workers:1, retries:0 }',
  );
  const file = join(dir, "tests/flow.e2e.ts");
  const marker = join(dir, "actions");
  const code = `import {test,describe} from "e2e";
import {appendFileSync} from "node:fs";
const mark=(id:string)=>async()=>{appendFileSync(${JSON.stringify(marker)}, id)};
describe("First",()=>test("and nested",mark("chosen")));
test("First and nested",mark("other"));
describe("Group",{serial:true},()=>{test("open",mark("open"));test("close",mark("close"))});
describe("Same",()=>test("line",mark("third")));test("Same line",mark("fourth"));
`;
  await writeFile(file, code);
  const service = createE2EProjectService(join(dir, "state"));
  const project = await service.open(dir, "trusted-project");
  const scope = { projectId: "local", ownerId: "local-human" };
  const run = (title: string) =>
    service.run(project.id, project.tests.find((test) => test.title === title)!.id, scope);
  const first = await wait(service, (await run("and nested")).id);
  assert.equal(first.upstreamStatus, "passed");
  assert.equal(first.results?.length, 1);
  assert.equal(first.results?.[0]?.caseId, project.tests[0]?.id);
  assert.equal(await readFile(marker, "utf8"), "chosen");
  await assert.rejects(run("open"), /just the chosen case/);
  await assert.rejects(run("Same line"), /just the chosen case/);
  await writeFile(
    file,
    code
      .replace(
        'describe("First",()=>test("and nested",mark("chosen")));',
        'test("First and nested",mark("changed"));',
      )
      .replace('test("First and nested",mark("other"));', ""),
  );
  await assert.rejects(run("and nested"), /just the chosen case/);
  assert.equal(await readFile(marker, "utf8"), "chosen");
  assert.equal((await service.list()).executions.length, 1);
  assert.ok(!(await readdir(dir)).some((name) => name.startsWith(".relay-e2e-")));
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
    const timeline = (await service.list()).executions;
    assert.equal(timeline[0]?.latestCases?.[0]?.caseId, project.tests[0]!.id);
    assert.equal(timeline[0]?.latestCases?.[0]?.status, "blocked");
    assert.equal(timeline[1]?.latestCases?.length, 1);
    assert.equal(timeline[1]?.latestCases?.[0]?.caseId, project.tests[1]!.id);
    assert.equal(timeline[1]?.latestCases?.[0]?.status, "failed");
    assert.equal((await service.execution(mixed.id)).results?.length, 2);
    const repeated = await readPersistedRun(only.runIds[0]!);
    assert.match(run.action, /^e2e:[a-f0-9]{32}:[a-f0-9]{32}$/);
    assert.equal(repeated?.action, run.action);
  } finally {
    app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("adds compatible tests to one isolated desktop suite without executing or overwriting", async () => {
  const dir = await mkdtemp(join(tmpdir(), "relay-reviewed-desktop-"));
  try {
    const service = createE2EProjectService(join(dir, "state"));
    const root = join(dir, "scratch");
    const input = {
      app: "/Applications/Example.app",
      isolatedProfile: true as const,
      role: "text" as const,
      label: "Ready",
      title: "Initial state",
    };
    const project = await service.open(root, "trusted-project", undefined, input);
    assert.equal(project.tests.length, 1);
    assert.equal(project.tests[0]?.target, "macOS");
    assert.equal(project.tests[0]!.title, "Initial state");
    const original = await readFile(join(root, "tests/launch.e2e.ts"), "utf8");
    const more = {
      ...input,
      append: true as const,
      title: "Submit a request",
      label: "Approved",
      scope: "Receipt",
      steps: [{ kind: "click" as const, target: { by: "button" as const, label: "Submit" } }],
    };
    await assert.rejects(service.open(root, "untrusted", undefined, more), /trust/i);
    await assert.rejects(
      service.open(root, "trusted-project", undefined, { ...more, app: "test.other" }),
      /same app/,
    );
    await assert.rejects(
      service.open(root, "trusted-project", undefined, { ...more, isolatedProfile: undefined }),
      /same app/,
    );
    const suite = await service.open(root, "trusted-project", undefined, more);
    assert.equal(suite.id, project.id);
    assert.equal(suite.tests.length, 2);
    await assert.rejects(service.open(root, "trusted-project", undefined, more), /already exists/);
    assert.equal(await readFile(join(root, "tests/launch.e2e.ts"), "utf8"), original);
    await assert.rejects(readFile(join(root, "replay.cua.js")), { code: "ENOENT" });
    assert.match(
      await readFile(join(root, "driver/accessibility.swift"), "utf8"),
      /--user-data-dir/,
    );
    assert.equal((await service.list()).executions.length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("mixed desktop suites keep pointer permission scoped to reviewed recordings", async () => {
  const dir = await mkdtemp(join(tmpdir(), "relay-mixed-desktop-"));
  try {
    const service = createE2EProjectService(join(dir, "state"));
    const semantic = {
      app: "/Applications/Example.app",
      role: "text" as const,
      label: "Ready",
      title: "Check readiness",
    };
    const pointer = {
      ...semantic,
      title: "Use canvas",
      physicalInput: true as const,
      steps: [
        {
          kind: "click" as const,
          target: { by: "point" as const, x: 20, y: 20, width: 300, height: 300 },
        },
      ],
    };
    const root = join(dir, "mixed");
    await service.open(root, "trusted-project", undefined, pointer);
    const config = await readFile(join(root, "e2e.config.ts"), "utf8");
    const suite = await service.open(root, "trusted-project", undefined, {
      ...semantic,
      append: true,
    });
    assert.equal(suite.tests.length, 2);
    assert.equal(await readFile(join(root, "e2e.config.ts"), "utf8"), config);
    const reviewed = (await readdir(root)).find((name) => name.startsWith("reviewed-"))!;
    assert.deepEqual(JSON.parse(await readFile(join(root, reviewed), "utf8")), semantic);
    const source = (await readdir(join(root, "tests"))).find((name) =>
      name.startsWith("recording-"),
    )!;
    assert.doesNotMatch(
      await readFile(join(root, "tests", source), "utf8"),
      /pointer|physicalInput/,
    );
    const basic = join(dir, "basic");
    await service.open(basic, "trusted-project", undefined, semantic);
    await assert.rejects(
      service.open(basic, "trusted-project", undefined, { ...pointer, append: true }),
      /input settings/,
    );
    assert.deepEqual(await readdir(join(basic, "tests")), ["launch.e2e.ts"]);
    assert.equal((await service.list()).executions.length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
