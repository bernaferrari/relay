import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";
import type { Report } from "e2e";
import { fleetHistory } from "./fleet-history.js";
import { investigateFleet } from "./fleet-investigate.js";
import { writeFleetJUnit } from "./fleet-junit.js";
import { readMonitor } from "./fleet-monitor.js";
import { fingerprint, runnerVersion, type FleetPlan } from "./fleet-plan.js";
import { inspect, part, reportFleet, timingHistory } from "./fleet-report.js";

async function temp(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "relay-verdict-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function planFor(ids: string[][], createdAt = 1000): FleetPlan {
  return {
    version: 1,
    runner: runnerVersion,
    target: "macOS",
    createdAt,
    deadline: createdAt + 60000,
    projectDigest: fingerprint("project"),
    inventoryDigest: fingerprint(ids),
    artifactDigest: fingerprint("build"),
    machines: ids.length,
    shards: ids.map((ids, i) => ({ index: i + 1, ids, estimateMs: 2000 })),
  };
}

function evidence(plan: FleetPlan, i = 0) {
  const shard = plan.shards[i];
  const results = shard.ids.map((id) => ({
    id,
    kind: "test",
    selected: true,
    targetId: plan.target,
    titlePath: ["Test"],
    file: "demo.e2e.ts",
    status: "passed",
    attempts: [
      {
        index: 0,
        status: "passed",
        durationMs: 1,
        cleanup: "complete",
        secondaryErrors: [],
        steps: [{ status: "passed", api: "expect.toBeVisible" }],
      },
    ],
  }));
  const run = {
    id: "run-" + i,
    runner: { name: "e2e", version: runnerVersion },
    startedAt: new Date(plan.createdAt).toISOString(),
    finishedAt: new Date(plan.createdAt + 100).toISOString(),
    targets: [{ id: plan.target }],
    shard: { index: shard.index, total: plan.shards.length },
    status: "passed",
    exitCode: 0,
    errors: [] as unknown[],
    results,
  };
  return { schemaVersion: "report-1", run };
}
function receipt(plan: FleetPlan, doc: { run: { exitCode: number } }, slot = 1) {
  return {
    planDigest: fingerprint(plan),
    artifactDirectory: ".relay/fleet-123456",
    slot,
    startedAt: plan.createdAt,
    finishedAt: plan.deadline - 1,
    exitCode: doc.run.exitCode,
    sha256: fingerprint(doc),
  };
}
async function seal(t: TestContext, plan: FleetPlan, docs: ReturnType<typeof evidence>[]) {
  const run = await temp(t);
  const write = (dir: string, file: string, data: unknown) =>
    writeFile(join(dir, file), JSON.stringify(data));
  await write(run, "plan.json", { plan, digest: fingerprint(plan) });
  for (const [i, doc] of docs.entries()) {
    const dir = part(run, i + 1);
    await mkdir(dir);
    const result = receipt(plan, doc, i + 1);
    await write(dir, "owner.json", result);
    await write(dir, "result.json", result);
    await write(dir, "report.json", doc);
  }
  return run;
}

test("a passing label cannot hide a skip, error, failed step, expected failure or retry", () => {
  const plan = planFor([["only"]]);
  for (const change of [
    { index: 1 },
    { skip: {} },
    { error: {} },
    { failure: {} },
    { expectedFailure: {} },
    { steps: [{ status: "passed", api: "test.step", error: {} }] },
    { steps: [{ status: "failed", api: "expect.toBeVisible" }] },
  ]) {
    const doc = evidence(plan);
    Object.assign(doc.run.results[0].attempts[0], change);
    const result = inspect(
      plan,
      plan.shards[0],
      receipt(plan, doc),
      Buffer.from(JSON.stringify(doc)),
    );
    assert.equal(result.status, "failed", JSON.stringify(change));
    assert.equal(result.tests[0].clean, false);
  }
});

test("reject resealed malformed results, conflicting tallies and unexpected executions", () => {
  const plan = planFor([["only"]]);
  const doc = evidence(plan);
  const [row] = doc.run.results;
  for (const change of [
    { id: [] },
    { id: " " },
    { errors: "" },
    { carried: {} },
    { summary: { failed: 1 } },
    { results: [{ ...row, selected: "true" }] },
    { results: [{ ...row, kind: "other" }] },
    { results: [row, { ...row, id: "hidden", selected: false }] },
    { results: [row, { ...row, status: "skipped", attempts: [], selected: false }] },
  ]) {
    const altered = { ...doc, run: { ...doc.run, ...change } };
    assert.throws(() =>
      inspect(plan, plan.shards[0], receipt(plan, altered), Buffer.from(JSON.stringify(altered))),
    );
  }
  const bad = { ...receipt(plan, doc), artifactDirectory: [".relay/fleet-123456"] };
  assert.throws(
    () =>
      inspect(
        plan,
        plan.shards[0],
        JSON.parse(JSON.stringify(bad)),
        Buffer.from(JSON.stringify(doc)),
      ),
    /receipt/,
  );
});

test("different cases cannot reuse the same attempt or present evidence from before the run", () => {
  const plan = planFor([["one", "two"]]);
  const doc = evidence(plan);
  const check = () =>
    inspect(plan, plan.shards[0], receipt(plan, doc), Buffer.from(JSON.stringify(doc)));
  const [first, second] = doc.run.results.map((result) => result.attempts[0]);
  Object.assign(first, { id: "reused" });
  Object.assign(second, { id: "reused" });
  assert.throws(check, /reused attempt/);
  Object.assign(second, { id: "different", startedAt: new Date(plan.createdAt - 1).toISOString() });
  assert.throws(check, /attempt evidence/);
});

test("shared run reports and CI never follow a symlink to verified content", async (t) => {
  const plan = planFor([["only"]]);
  const run = await seal(t, plan, [evidence(plan)]);
  assert.equal((await reportFleet(run)).status, "passed");
  for (const file of ["owner.json", "report.json", "result.json"]) {
    const path = join(part(run, 1), file);
    await rename(path, path + ".original");
    await symlink(path + ".original", path);
    assert.equal((await reportFleet(run)).counts.invalid, 1);
    assert.equal((await writeFleetJUnit(run, join(run, file + ".xml"))).errors, 1);
    await rename(path + ".original", path);
  }
  await rm(join(part(run, 1), "report.json"));
  assert.equal((await reportFleet(run)).counts.invalid, 1);
});

test("duplicate run IDs invalidate both portable shards in the summary, page, monitor and timing samples", async (t) => {
  const plan: FleetPlan = {
    ...planFor([["one"], ["two"]]),
    version: 2,
    transport: "artifacts",
    cycleId: "3d0cc129-12fe-45c4-9836-b12866458679",
    assignment: [1, 2],
  };
  const docs = plan.shards.map((_, i) => evidence(plan, i));
  docs[1].run.id = docs[0].run.id;
  const run = await seal(t, plan, docs);
  const html = join(run, "report.html");
  const result = await reportFleet(run, html);
  assert.equal(result.status, "incomplete");
  assert.equal(result.counts.invalid, 2);
  assert.equal(result.completedCases, 0);
  assert.equal((await timingHistory(run)).size, 0);
  assert.equal((await readMonitor({ run }))?.invalid, 2);
  assert.equal((await investigateFleet(run)).affectedCases, 2);
  assert.equal((await writeFleetJUnit(run, join(run, "ci.xml"))).errors, 2);
  assert.equal((await readFile(html, "utf8")).match(/data-state="Missing"/g)?.length, 2);
});

test("a runner error alongside a failed assertion blocks every case and cannot create a regression", async (t) => {
  const plan = planFor([["failure", "sibling"]]);
  const doc = evidence(plan);
  const first = doc.run.results[0];
  first.status = first.attempts[0].status = doc.run.status = "failed";
  Object.assign(first.attempts[0], { error: { phase: "body", category: "test" } });
  doc.run.exitCode = 1;
  doc.run.errors.push({ message: "private-runner-error" });
  const run = await seal(t, plan, [doc]);
  const html = join(run, "report.html");
  const result = await reportFleet(run, html);
  assert.equal(result.status, "failed");
  assert.equal(result.uncleanCases, 2);
  const summary = JSON.parse(await readFile(result.summaryFile, "utf8"));
  assert.equal(summary.results[0].tests[1].clean, false);
  assert.equal(summary.failures.length, 2);
  const xml = await writeFleetJUnit(run, join(run, "ci.xml"));
  assert.equal(xml.errors, 2);
  const page = await readFile(html, "utf8");
  assert.equal(page.match(/data-state="Review"/g)?.length, 2);
  assert.doesNotMatch(page, /private-runner-error/);
  const monitor = await readMonitor({ run });
  assert.equal(monitor?.unclean, 2);
  assert.equal(monitor?.slots[0].unclean, 2);
  assert.equal((await investigateFleet(run)).affectedCases, 2);
  const history = await fleetHistory({ runs: [run] });
  assert.equal(history.runs[0].inconclusive, 2);
  assert.equal(history.runs[0].passed, 0);
});

test("real offline E2E serial members use their own steps, duration and shared cleanup", async (t) => {
  const project = await temp(t);
  await symlink(join(import.meta.dirname, "../node_modules"), join(project, "node_modules"), "dir");
  await mkdir(join(project, "tests"));
  await writeFile(join(project, "package.json"), '{"name":"offline","type":"module"}');
  await writeFile(
    join(project, "e2e.config.ts"),
    'export default {targets:[{name:"macOS",platform:"macos"}]}',
  );
  await writeFile(
    join(project, "tests", "offline.e2e.ts"),
    `import {test} from "e2e";
    test.describe("serial", {serial:true},()=>{
      test("first",async()=>{await test.step("one",async()=>{})});
      test("second",async()=>{await test.step("two",async()=>{})});
    })`,
  );
  const start = Date.now();
  await promisify(execFile)(
    join(project, "node_modules/.bin/e2e"),
    ["run", "--shard", "1/1", "--workers", "1", "--retries", "0"],
    {
      cwd: project,
      env: { ...process.env, HOME: project, E2E_TELEMETRY_DISABLED: "1", CI: "true" },
      timeout: 30000,
    },
  );
  const doc: Report = JSON.parse(await readFile(join(project, ".e2e/report.json"), "utf8"));
  const plan = planFor([doc.run.results.map((r) => r.id)], start);
  const check = () =>
    inspect(plan, plan.shards[0], receipt(plan, doc), Buffer.from(JSON.stringify(doc)), {
      capture(rows) {
        assert.deepEqual(
          rows.map((r) => r.attempts[0].steps.length),
          [1, 1],
        );
      },
    });
  const result = check();
  const group = doc.run.serialGroups[0].attempts[0];
  assert.equal(result.status, "passed");
  assert.deepEqual(
    result.tests.map((r) => r.durationMs),
    group.members.map((m) => m.durationMs),
  );
  group.cutRetry = true;
  assert.equal(check().status, "failed");
  group.cutRetry = false;
  group.members[1].testId = group.members[0].testId;
  assert.throws(check, /serial attempt/);
});
