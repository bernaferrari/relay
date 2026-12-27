import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { distribute, fingerprint, runnerVersion, type FleetPlan } from "./fleet-plan.js";
import { writeFleetJUnit } from "./fleet-junit.js";

type State =
  | "pass"
  | "fail"
  | "pending"
  | "unfinished"
  | "late"
  | "duplicate"
  | "invalid"
  | "runner"
  | "setup"
  | "retry"
  | "missing";
const secret = 'private "<&> 👩🏿‍🔬\u0001\u0000\ud800';
const id = (n: number) => secret + "-" + n;
async function fixture(t: TestContext, states: State[], portable = false) {
  const run = await mkdtemp(join(tmpdir(), "relay-junit-"));
  t.after(() => rm(run, { recursive: true, force: true }));
  const out = join(run, "ci.xml");
  const base: FleetPlan = {
    version: 1,
    runner: runnerVersion,
    createdAt: 0,
    deadline: 5000,
    target: "macOS",
    artifactDigest: fingerprint("build"),
    inventoryDigest: fingerprint("cases"),
    projectDigest: fingerprint("project"),
    machines: 2,
    shards: states.map((_, i) => ({
      index: i + 1,
      ids: [id(2 * i), id(2 * i + 1)],
      estimateMs: 2000,
    })),
  };
  const plan: FleetPlan = portable
    ? {
        ...base,
        version: 2,
        transport: "artifacts",
        cycleId: "f8ac1d60-0b2a-414b-9a9f-d31ee6facd27",
        assignment: distribute(base).assignment,
      }
    : base;
  const digest = fingerprint(plan);
  await writeFile(join(run, "plan.json"), JSON.stringify({ plan, digest }));
  await writeFile(join(run, "summary.json"), '{"status":"passed"}');
  for (const [i, state] of states.entries()) {
    if (state === "pending") continue;
    const index = i + 1;
    const directory = join(run, "shard-" + index);
    await mkdir(directory);
    const owner = {
      slot: state === "unfinished" ? secret : (i % 2) + 1,
      startedAt: 1000,
      artifactDirectory: ".relay/fleet-abcdef",
      planDigest: digest,
    };
    await writeFile(join(directory, "owner.json"), JSON.stringify(owner));
    if (state === "unfinished") continue;
    const results = plan.shards[i].ids.map((caseId, j) => {
      const status = state === "fail" && j === 0 ? "failed" : "passed";
      const attempt = {
        status,
        durationMs: j === 0 ? 1250 : 2050,
        cleanup: "complete",
        secondaryErrors: [],
        steps: [],
      };
      return {
        kind: "test",
        selected: true,
        id: caseId,
        titlePath: [secret],
        file: secret,
        targetId: plan.target,
        status,
        attempts: state === "retry" && j === 0 ? [attempt, attempt] : [attempt],
      };
    });
    if (state === "missing") results.pop();
    if (state === "setup") results.unshift({ ...results[0], kind: "setup", status: "failed" });
    const exitCode = state === "runner" ? 2 : state === "fail" ? 1 : 0;
    const report = {
      schemaVersion: "report-1",
      run: {
        id: state === "duplicate" ? secret : secret + i,
        runner: { name: "e2e", version: runnerVersion },
        shard: { index, total: states.length },
        startedAt: new Date(1000).toISOString(),
        finishedAt: new Date(4700).toISOString(),
        status: exitCode ? "failed" : "passed",
        targets: [{ id: plan.target }],
        exitCode,
        errors: state === "runner" ? [secret] : [],
        results,
      },
    };
    await writeFile(join(directory, "report.json"), JSON.stringify(report));
    await writeFile(
      join(directory, "result.json"),
      JSON.stringify({
        ...owner,
        finishedAt: state === "late" ? 5100 : 4800,
        exitCode,
        sha256: state === "invalid" ? fingerprint("tampered") : fingerprint(report),
      }),
    );
  }
  return { run, out };
}

test("one stable identity per planned case with duration and no private data", async (t) => {
  const { run, out } = await fixture(t, ["pass", "pass"]);
  assert.deepEqual(await writeFleetJUnit(run, out), {
    status: "passed",
    tests: 4,
    failures: 0,
    errors: 0,
    durationMs: 6600,
  });
  const xml = await readFile(out, "utf8");
  assert.match(xml, /^<\?xml version="1.0" encoding="UTF-8"\?>/);
  assert.match(
    xml,
    /<testsuites name="relay" tests="4" failures="0" errors="0" skipped="0" time="6.600">/,
  );
  assert.equal(xml.match(/<testcase /g)?.length, 4);
  assert.ok(xml.includes('name="case-' + fingerprint(id(0)) + '" time="1.250"'));
  assert.match(xml, /<property name="relay.slot" value="2"/);
  assert.doesNotMatch(xml, /private|[^\x20-\x7e\n]|<error|<failure/);
  assert.equal((await stat(out)).mode & 0o077, 0);
  await assert.rejects(writeFleetJUnit(run, out), { code: "EEXIST" });
  assert.equal(await readFile(out, "utf8"), xml);
  await assert.rejects(writeFleetJUnit(run, join(run, "ci.txt")), /xml/);
});

test("a failing case or retry remains a failure beside its clean sibling", async (t) => {
  const { run, out } = await fixture(t, ["fail", "retry"]);
  const report = await writeFleetJUnit(run, out);
  assert.equal(report.status, "failed");
  assert.equal(report.failures, 2);
  assert.equal(report.errors, 0);
  const xml = await readFile(out, "utf8");
  assert.equal(xml.match(/<failure type="relay.unclean"/g)?.length, 2);
  assert.match(xml, /Shard 2, slot 2/);
  assert.doesNotMatch(xml, /private/);
});

test("late or infrastructure-only failures invalidate every case in that shard", async (t) => {
  const { run, out } = await fixture(t, ["late", "setup", "runner", "pass"]);
  const report = await writeFleetJUnit(run, out);
  assert.equal(report.status, "failed");
  assert.equal(report.errors, 6);
  const xml = await readFile(out, "utf8");
  assert.equal(xml.match(/<error type="relay.deadline"/g)?.length, 2);
  assert.equal(xml.match(/<error type="relay.infrastructure"/g)?.length, 4);
  assert.doesNotMatch(xml, /private/);
});

test("incomplete evidence and duplicate run IDs on either side are errors, never skips", async (t) => {
  const { run, out } = await fixture(t, [
    "duplicate",
    "duplicate",
    "unfinished",
    "pending",
    "invalid",
    "missing",
  ]);
  const report = await writeFleetJUnit(run, out);
  assert.equal(report.status, "incomplete");
  assert.equal(report.tests, 12);
  assert.equal(report.errors, 12);
  const xml = await readFile(out, "utf8");
  assert.equal(xml.match(/<testcase /g)?.length, 12);
  assert.equal(xml.match(/<error type="relay.duplicate"/g)?.length, 4);
  assert.equal(xml.match(/<error type="relay.invalid"/g)?.length, 4);
  assert.match(xml, /Shard 3, slot unknown/);
  assert.match(xml, /type="relay.pending"/);
  assert.doesNotMatch(xml, /private|<skipped/);
  assert.equal(await readFile(join(run, "summary.json"), "utf8"), '{"status":"passed"}');
});

test("portable plans identify the assigned worker even when its artifact never arrives", async (t) => {
  const { run, out } = await fixture(t, ["pass", "pending"], true);
  const result = await writeFleetJUnit(run, out);
  assert.equal(result.status, "incomplete");
  assert.equal(result.errors, 2);
  assert.match(await readFile(out, "utf8"), /Shard 2, slot 2/);
});

test("invalid plans abort before creating any output", async (t) => {
  const { run, out } = await fixture(t, ["pass"]);
  const path = join(run, "plan.json");
  const { plan } = JSON.parse(await readFile(path, "utf8"));
  plan.shards[0].ids.push(plan.shards[0].ids[0]);
  await writeFile(path, JSON.stringify({ plan, digest: fingerprint(plan) }));
  await assert.rejects(writeFleetJUnit(run, out), /overlapping/);
  await assert.rejects(stat(out), { code: "ENOENT" });
});
