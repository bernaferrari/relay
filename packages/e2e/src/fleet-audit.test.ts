import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { auditFleet } from "./fleet-audit.js";
import { auditPage } from "./fleet-audit-view.js";
import { readDispatch } from "./fleet-dispatch.js";
import { fingerprint, runnerVersion, type FleetPlan } from "./fleet-plan.js";
import { selectionDigest } from "./fleet-selection.js";
import { defaults, windowName } from "./suite.js";

const asOf = Date.parse("2026-12-27T00:15:00Z");
const period = 180 * 60000;
const suite = { ...defaults, offsetMinutes: 15 };
const start = (n: number) => asOf - n * period;
async function fixture(t: TestContext) {
  const pool = await mkdtemp(join(tmpdir(), "relay-audit-private-"));
  t.after(() => rm(pool, { force: true, recursive: true }));
  return pool;
}
const write = (path: string, data: unknown) => writeFile(path, JSON.stringify(data));
async function scheduled(
  pool: string,
  n: number,
  options: {
    id?: string;
    runId?: string;
    failed?: boolean;
    late?: boolean;
    duration?: number;
  } = {},
) {
  const createdAt = start(n);
  const run = join(pool, windowName(createdAt));
  const id = options.id ?? "private-case";
  const plan: FleetPlan = {
    version: 1,
    runner: runnerVersion,
    target: suite.target,
    createdAt,
    deadline: createdAt + (options.duration ?? period),
    projectDigest: fingerprint("private-project"),
    artifactDigest: fingerprint("private-build"),
    inventoryDigest: fingerprint([id]),
    machines: 2,
    shards: [{ index: 1, ids: [id], estimateMs: 60000 }],
  };
  const digest = fingerprint(plan);
  const dir = join(run, "shard-1");
  const planner = join(run + ".election", "planner");
  const dispatch = join(planner, "dispatch.json");
  await mkdir(planner, { recursive: true });
  await mkdir(dir, { recursive: true });
  await write(dispatch, { digest });
  await write(join(run, "plan.json"), { plan, digest });
  await write(join(run, "summary.json"), { status: "passed", data: "private-misleading-summary" });
  const startedAt = createdAt + 100;
  const finishedAt = options.late ? plan.deadline + 1 : startedAt + 500;
  const owner = {
    planDigest: digest,
    slot: 1,
    startedAt,
    artifactDirectory: ".relay/fleet-ABCDEF",
  };
  const status = options.failed ? "failed" : "passed";
  const exitCode = options.failed ? 1 : 0;
  const doc = {
    schemaVersion: "report-1",
    run: {
      id: options.runId ?? "private-execution-" + n,
      shard: { index: 1, total: 1 },
      status,
      exitCode,
      runner: { name: "e2e", version: runnerVersion },
      targets: [{ id: plan.target }],
      errors: [],
      startedAt: new Date(startedAt).toISOString(),
      finishedAt: new Date(finishedAt).toISOString(),
      results: [
        {
          id,
          kind: "test",
          targetId: plan.target,
          selected: true,
          titlePath: ["private-title"],
          file: "private-file",
          status,
          attempts: [
            {
              status,
              cleanup: "complete",
              secondaryErrors: [],
              durationMs: 500,
              steps: [],
              ...(options.failed ? { error: { message: "private-secret" } } : {}),
            },
          ],
        },
      ],
    },
  };
  await write(join(dir, "owner.json"), owner);
  await write(join(dir, "result.json"), {
    ...owner,
    exitCode,
    finishedAt,
    sha256: fingerprint(doc),
  });
  await write(join(dir, "report.json"), doc);
  return { run, dir, dispatch, plan };
}

test("count closed windows across UTC midnight even when no run was created", async (t) => {
  const pool = await fixture(t);
  const prior = await scheduled(pool, 2);
  await scheduled(pool, 0);
  const request = { pool, suite, windows: 3, asOf };
  const report = await auditFleet(request);
  assert.equal(report.status, "incomplete");
  assert.deepEqual(report.counts, { passed: 1, failed: 0, incomplete: 0, missing: 2 });
  assert.deepEqual(
    report.windows.map((row) => row.state),
    ["missing", "passed", "missing"],
  );
  assert.equal(report.windows[0].start, "2026-12-26T21:15:00.000Z");
  assert.equal(report.closedThrough, new Date(asOf).toISOString());
  assert.equal((await auditFleet({ ...request, asOf: asOf - 1, windows: 1 })).status, "healthy");
  assert.equal(
    (await auditFleet({ ...request, asOf: asOf + period - 1, windows: 1 })).status,
    "incomplete",
  );
  const page = auditPage(report);
  assert.match(page, /No scheduled run found/);
  assert.match(page, /default-src 'none'/);
  assert.doesNotMatch(JSON.stringify(report) + page, /private-|https?:\/\/|<script/);
  assert.match(await readFile(join(prior.run, "summary.json"), "utf8"), /misleading/);
  assert.deepEqual((await readdir(prior.run)).sort(), ["plan.json", "shard-1", "summary.json"]);
});

test("require verified dispatch, exact schedule, count and reviewed case IDs", async (t) => {
  const pool = await fixture(t);
  const valid = await scheduled(pool, 1);
  await scheduled(pool, 2, { id: "private-replacement" });
  await scheduled(pool, 3, { duration: period - 1 });
  const wrong = await scheduled(pool, 4);
  await write(wrong.dispatch, { digest: fingerprint("other") });
  const failed = await scheduled(pool, 5);
  await rm(failed.run, { recursive: true });
  await write(failed.dispatch, { failed: true });
  const unconfirmed = await scheduled(pool, 6);
  await rm(unconfirmed.dispatch);
  const request = {
    pool,
    asOf,
    windows: 6,
    suite: { ...suite, selectionDigest: selectionDigest(valid.plan) },
  };
  const report = await auditFleet(request);
  assert.equal(report.selectionLocked, true);
  assert.deepEqual(
    report.windows.map((r) => r.issues),
    [[], ["selection"], ["schedule"], ["dispatch"], ["planning"], ["dispatch"]],
  );
  assert.deepEqual(
    (await auditFleet({ ...request, windows: 1, suite: { ...suite, minimumTests: 2 } })).windows[0]
      .issues,
    ["coverage"],
  );
  assert.deepEqual(
    (await auditFleet({ ...request, windows: 1, suite: { ...suite, target: "unrelated" } }))
      .windows[0].issues,
    ["schedule"],
  );
});

test("fail closed on rejected, missing, abandoned and reused evidence", async (t) => {
  const pool = await fixture(t);
  await scheduled(pool, 1, { failed: true });
  await scheduled(pool, 2, { late: true });
  const clean = await scheduled(pool, 3, { runId: "private-copy" });
  await scheduled(pool, 4, { runId: "private-copy" });
  const pending = await scheduled(pool, 5);
  await rm(pending.dir, { recursive: true });
  const unfinished = await scheduled(pool, 6);
  await rm(join(unfinished.dir, "result.json"));
  const corrupt = await scheduled(pool, 7);
  await write(join(corrupt.dir, "report.json"), { status: "passed" });
  const request = { pool, suite, asOf, windows: 7 };
  const report = await auditFleet(request);
  assert.equal(report.status, "incomplete");
  assert.deepEqual(
    report.windows.map((r) => r.issues),
    [["tests"], ["late"], ["duplicate"], ["duplicate"], ["pending"], ["unfinished"], ["invalid"]],
  );
  assert.ok(report.windows.every((r) => !r.clean));
  assert.equal(report.windows[2].reported, 0);
  assert.equal(report.windows[3].reported, 0);
  assert.equal((await auditFleet({ ...request, windows: 2 })).status, "failed");
  assert.match(await readFile(join(clean.dir, "report.json"), "utf8"), /private-copy/);
});

test("never use linked or malformed coordinator decisions", async (t) => {
  const pool = await fixture(t);
  const original = await scheduled(pool, 1);
  const linked = await scheduled(pool, 2);
  await rm(linked.dispatch);
  assert.equal(await readDispatch(pool, start(2)), undefined);
  await symlink(original.dispatch, linked.dispatch);
  await assert.rejects(readDispatch(pool, start(2)), /coordinator decision/);
  await rm(linked.run + ".election", { recursive: true });
  await symlink(original.run + ".election", linked.run + ".election", "dir");
  await assert.rejects(readDispatch(pool, start(2)), /coordinator decision/);
  for (const value of [
    { digest: fingerprint("case"), failed: true },
    { digest: "invalid" },
    null,
    [],
    { failed: false },
  ]) {
    await write(original.dispatch, value);
    await assert.rejects(readDispatch(pool, start(1)), /coordinator decision/);
  }
  const report = await auditFleet({ pool, suite, asOf, windows: 2 });
  assert.ok(
    report.windows.every((row) => row.state === "incomplete" && row.issues[0] === "dispatch"),
  );
});

test("CI status codes, strict UTC dates and exclusive exports preserve existing output", async (t) => {
  const pool = await fixture(t);
  const file = join(pool, "suite.json");
  const output = join(pool, "audit.html");
  await write(file, suite);
  const cli = (...args: string[]) =>
    promisify(execFile)(
      process.execPath,
      [
        "--import",
        "tsx",
        join(import.meta.dirname, "../scripts/audit.ts"),
        "--pool",
        pool,
        "--suite",
        file,
        ...args,
      ],
      { timeout: 30000 },
    );
  const args = ["--windows", "1", "--as-of", new Date(asOf).toISOString()];
  await assert.rejects(cli(...args), { code: 3 });
  const run = await scheduled(pool, 1);
  const result = await cli(...args, "--html", output);
  assert.equal(JSON.parse(result.stdout).status, "healthy");
  const before = await readFile(output, "utf8");
  assert.match(before, /All windows passed/);
  await assert.rejects(cli(...args, "--html", output), { code: 3 });
  assert.equal(await readFile(output, "utf8"), before);
  await assert.rejects(cli(...args, "--windows", "2"), { code: 3 });
  await assert.rejects(cli("--as-of", "2026-02-30T00:15:00Z"), { code: 3 });
  await assert.rejects(cli("--as-of", "2026-12-27T00:15:00"), { code: 3 });
  await rm(run.run, { recursive: true });
  await rm(run.run + ".election", { recursive: true });
  await scheduled(pool, 1, { failed: true });
  await assert.rejects(cli(...args), { code: 1 });
  for (const windows of [0, 129, 1.5, NaN])
    await assert.rejects(auditFleet({ pool, suite, asOf, windows }));
});
