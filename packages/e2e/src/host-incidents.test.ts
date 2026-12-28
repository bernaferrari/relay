import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { Report } from "e2e";
import { fleetIncidentSchema } from "@relay/protocol";
import { fingerprint, runnerVersion, sha, type FleetPlan } from "./fleet-plan.js";
import { inspect } from "./fleet-report.js";
import {
  invalidateIncidents,
  listIncidents,
  recordInterrupted,
  recordShard,
  reviewIncident,
} from "./host-incidents.js";
import { type HostJob } from "./host-model.js";
import { openHostStorage, type HostTransaction } from "./host-storage.js";

type Options = {
  project?: string;
  target?: string;
  build?: string;
  shards?: number[][];
  failed?: number[];
  distinct?: boolean;
  worker?: string;
  code?: string;
  cleanup?: string;
  retry?: boolean | "mixed";
  setup?: boolean;
  runnerError?: boolean;
};

function workload(id: string, createdAt: number, options: Options = {}) {
  const cases = options.shards ?? [[1, 2]];
  const caseId = (n: number) => "private-test-" + n;
  const plan: FleetPlan = {
    version: 1,
    createdAt,
    target: options.target ?? "macOS",
    runner: runnerVersion,
    machines: 2,
    deadline: createdAt + 1000,
    projectDigest: sha(options.project ?? "project"),
    artifactDigest: sha(options.build ?? "build"),
    inventoryDigest: fingerprint(cases),
    shards: cases.map((tests, i) => ({ index: i + 1, ids: tests.map(caseId), estimateMs: 1 })),
  };
  const job: HostJob = {
    id,
    createdAt,
    target: plan.target,
    tests: cases.flat().length,
    digest: fingerprint(plan),
    status: "queued",
    deadline: plan.deadline,
    shards: cases.map((tests, i) => ({
      index: i + 1,
      state: "queued",
      tests: tests.length,
      updatedAt: createdAt,
      worker: options.worker,
    })),
  };
  async function complete(tx: HostTransaction, index: number) {
    const shard = plan.shards[index - 1];
    const results = cases[index - 1].map((n) => {
      const failed = options.failed?.includes(n);
      const status = failed ? "failed" : "passed";
      const error = failed
        ? {
            code: options.code ?? "ASSERTION_FAILED",
            message: "private-credential",
            details: {
              expected: "private-expected",
              observed: options.distinct ? n : "private-observed",
            },
          }
        : undefined;
      const attempt = {
        status,
        cleanup: options.cleanup ?? "complete",
        durationMs: 1,
        steps: failed
          ? [
              {
                status,
                index: 2,
                api: "expect.toBeVisible",
                kind: "assertion",
                source: { file: "private-file", line: 11 },
                label: "private-label",
                error,
              },
            ]
          : [],
        secondaryErrors: [],
        error,
      };
      return {
        id: caseId(n),
        kind: "test",
        titlePath: ["private-title"],
        file: "private-file",
        targetId: plan.target,
        selected: true,
        status,
        attempts:
          options.retry === "mixed" && failed
            ? [attempt, { ...attempt, status: "passed", steps: [], error: undefined }]
            : options.retry
              ? [attempt, attempt]
              : [attempt],
      };
    });
    if (options.setup)
      results.unshift({ ...results[0], id: "private-setup", kind: "setup", status: "failed" });
    const failed = results.some((row) => row.status === "failed");
    const exitCode = failed ? 1 : 0;
    const bytes = Buffer.from(
      JSON.stringify({
        schemaVersion: "report-1",
        run: {
          id: id + "-" + index,
          runner: { name: "e2e", version: runnerVersion },
          shard: { index, total: cases.length },
          startedAt: new Date(createdAt).toISOString(),
          finishedAt: new Date(createdAt + 10).toISOString(),
          targets: [{ id: plan.target }],
          exitCode,
          status: failed ? "failed" : "passed",
          errors: options.runnerError ? [{ message: "private-runner" }] : [],
          results,
        },
      }),
    );
    let selected: Readonly<Report["run"]["results"]> = [];
    const verdict = inspect(
      plan,
      shard,
      {
        slot: 1,
        startedAt: createdAt,
        finishedAt: createdAt + 10,
        artifactDirectory: ".relay/fleet-Abcd12",
        exitCode,
        planDigest: job.digest,
        sha256: sha(bytes),
      },
      bytes,
      {
        capture(rows) {
          selected = rows;
        },
      },
    );
    job.shards[index - 1].state = verdict.status;
    job.status = job.shards.some((s) => s.state === "queued")
      ? "queued"
      : job.shards.some((s) => s.state === "failed")
        ? "failed"
        : "passed";
    await recordShard(tx, job, plan, verdict, selected);
  }
  return { complete, job, plan };
}

async function fixture(t: TestContext, sqlite = ":memory:") {
  const db = await openHostStorage({ sqlite });
  t.after(() => db.close());
  return {
    db,
    run: (name: string, at: number, options: Options = {}) =>
      db.transaction((tx) => workload(name, at, options).complete(tx, 1)),
    list: () => db.transaction(listIncidents),
    review: (id: string, job: string, decision: "assign" | "resolve", owner = "qa-lead") =>
      db.transaction((tx) => reviewIncident(tx, id, job, decision, owner)),
    invalidate: (id: string) => db.transaction((tx) => invalidateIncidents(tx, id)),
  };
}

test("multi-shard failures are grouped once and indexed without raw case data", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "relay-incident-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "journal.db");
  const f = await fixture(t, file);
  const job = workload("initial", 10, { shards: [[1], [2], [3]], failed: [1, 2] });
  for (const index of [2, 1]) await f.db.transaction((tx) => job.complete(tx, index));
  assert.deepEqual(await f.list(), []);
  await f.db.transaction((tx) => job.complete(tx, 3));
  const [item] = await f.list();
  assert.match(item.id, /^[0-9a-f]{64}$/);
  assert.equal(item.kind, "assertion");
  assert.equal(item.occurrences, 1);
  assert.equal(item.affected, 2);
  assert.equal(item.triage?.evidence.shard, 1);
  assert.equal(item.state, "open");
  assert.equal(item.firstJob, "initial");
  await f.db.transaction(async (tx) => {
    const keys = await tx.keys("incident:");
    assert.ok(keys.every((key) => !key.includes("pending")));
    for (const key of keys) assert.doesNotMatch((await tx.get(key))!, /private-/);
  });
  await f.db.close();
  const reopened = await fixture(t, file);
  assert.deepEqual(await reopened.list(), [item]);
  await reopened.run("again", 20, { failed: [1] });
  const [next] = await reopened.list();
  assert.equal(next.id, item.id);
  assert.equal(next.occurrences, 2);
  assert.equal(next.affected, 2);
  assert.equal(next.lastJob, "again");
});

test("review requires complete scoped recovery, preserves the owner, and fences stale run decisions", async (t) => {
  const f = await fixture(t);
  await f.run("bad", 10, { failed: [1, 2] });
  const [{ id }] = await f.list();
  await assert.rejects(f.review(id, "bad", "resolve"), /verified clean/);
  await assert.rejects(f.review(id, "bad", "assign", "not an owner"), /Invalid incident/);
  const assigned = await f.review(id, "bad", "assign");
  await f.run("partial", 20, { shards: [[1]] });
  await f.run("other-target", 30, { target: "tablet" });
  await f.run("other-project", 40, { project: "app-two" });
  await f.run("older", 5);
  const pending = workload("incomplete", 50, { shards: [[1, 2], [3]] });
  await f.db.transaction((tx) => pending.complete(tx, 1));
  assert.deepEqual(await f.list(), [assigned]);
  await f.run("good", 60);
  const [passing] = await f.list();
  assert.equal(passing.state, "passing");
  assert.equal(passing.possibleFlake, true);
  await assert.rejects(f.review(id, "bad", "assign", "alice"), /changed/);
  const reviewed = await f.review(id, "good", "resolve");
  assert.equal(reviewed.state, "resolved");
  await f.run("late-failure", 55, { failed: [2] });
  assert.deepEqual(await f.list(), [reviewed]);
  await f.run("new-failure", 70, { failed: [1] });
  const [again] = await f.list();
  assert.equal(again.state, "open");
  assert.equal(again.owner, "qa-lead");
  assert.equal(again.occurrences, 2);
  assert.equal(again.firstJob, "bad");
  await f.run("fixed", 80, { build: "new-build" });
  assert.equal((await f.list())[0].possibleFlake, false);
});

test("duplicate upstream evidence withdraws a previously reviewed recovery only for its job", async (t) => {
  const f = await fixture(t);
  await f.run("bad", 10, { failed: [1] });
  await f.run("good", 20);
  const [{ id }] = await f.list();
  const reviewed = await f.review(id, "good", "resolve");
  await f.invalidate("unrelated");
  assert.deepEqual(await f.list(), [reviewed]);
  await f.invalidate("good");
  const [retracted] = await f.list();
  assert.equal(retracted.state, "open");
  assert.equal(retracted.possibleFlake, false);
  assert.equal(retracted.owner, "qa-lead");
  await assert.rejects(f.review(id, "good", "resolve"), /verified clean/);
  await f.run("fresh", 30);
  await f.invalidate("good");
  assert.equal((await f.list())[0].state, "passing");
});

test("different projects and targets have independent investigations for the same symptom", async (t) => {
  const f = await fixture(t);
  await f.run("bad", 10, { failed: [1] });
  await f.run("bad-two", 20, { failed: [1], project: "two" });
  await f.run("bad-three", 30, { failed: [1], target: "mobile" });
  await f.run("good", 40);
  const rows = await f.list();
  assert.equal(new Set(rows.map((row) => row.id)).size, 3);
  assert.deepEqual(
    rows.filter((row) => row.state === "passing").map((row) => row.firstJob),
    ["bad"],
  );
});

test("hundreds of distinct diagnoses use a bounded query count and publish at most 100 items", async (t) => {
  const f = await fixture(t);
  const ids = Array.from({ length: 800 }, (_, n) => n);
  const job = workload("many", 10, { failed: ids, distinct: true, shards: [ids] });
  let queries = 0;
  await f.db.transaction(async (tx) => {
    await job.complete(
      {
        ...tx,
        get: (key) => {
          queries++;
          return tx.get(key);
        },
        put: (key, value) => {
          queries++;
          return tx.put(key, value);
        },
      },
      1,
    );
  });
  assert.ok(queries <= 40);
  assert.equal((await f.list()).length, 100);
  await f.run("recovered", 20, { shards: [ids] });
  const rows = await f.list();
  assert.equal(rows.length, 100);
  assert.ok(rows.every((row) => row.state === "passing"));
});

test("suspected regressions require complete clean coverage of the affected tests on another build", async (t) => {
  const f = await fixture(t);
  await f.run("other-scope", 10, { project: "other-project", build: "previous" });
  await f.run("partial", 20, { shards: [[1]], build: "previous" });
  await f.run("initial", 30, { failed: [1, 2], worker: "studio-west" });
  const [item] = await f.list();
  assert.equal(item.triage?.category, "assertion");
  assert.equal(item.triage?.baselineJob, undefined);
  assert.deepEqual(item.triage?.evidence, {
    jobId: "initial",
    worker: "studio-west",
    shard: 1,
    line: 11,
    step: 3,
    caseHash: fingerprint("private-test-1"),
  });
  assert.equal(item.triage?.affectedNow, 2);
  await f.run("good", 40, { build: "previous" });
  await f.run("again", 50, { failed: [1] });
  const [recurrence] = await f.list();
  assert.equal(recurrence.id, item.id);
  assert.equal(recurrence.triage?.category, "regression");
  assert.equal(recurrence.triage?.priority, "high");
  assert.equal(recurrence.triage?.baselineJob, "good");
  assert.equal(recurrence.triage?.recurrences, 1);
  assert.equal(recurrence.affected, 2);
  assert.equal(recurrence.triage?.affectedNow, 1);
  assert.doesNotMatch(JSON.stringify(recurrence), /private-|ASSERTION_FAILED/);
  await f.invalidate("good");
  const [retracted] = await f.list();
  assert.equal(retracted.triage?.category, "assertion");
  assert.equal(retracted.triage?.baselineJob, undefined);
  await f.invalidate("partial");
  await f.run("another", 60, { failed: [1] });
  assert.equal((await f.list())[0].triage?.category, "assertion");
  await f.invalidate("another");
  const [uncertain] = await f.list();
  assert.equal(uncertain.triage?.category, "review");
  assert.equal(uncertain.triage?.priority, "high");
  assert.equal(uncertain.state, "open");
});

test("same-build changes suggest instability and preserve the exact failing evidence through review", async (t) => {
  const f = await fixture(t);
  await f.run("before", 10);
  await f.run("bad", 20, { failed: [1] });
  const [suspect] = await f.list();
  assert.equal(suspect.triage?.category, "flake");
  assert.equal(suspect.state, "open");
  assert.equal(suspect.possibleFlake, false);
  await f.run("after", 30);
  const [next] = await f.list();
  assert.equal(next.possibleFlake, true);
  assert.equal(next.triage?.category, "flake");
  assert.equal(next.triage?.priority, "low");
  assert.equal(next.triage?.affectedNow, 0);
  assert.equal(next.triage?.baselineJob, "before");
  assert.equal(next.triage?.recoveredJob, "after");
  assert.deepEqual(next.triage?.evidence, suspect.triage?.evidence);
  const reviewed = await f.review(next.id, "after", "resolve");
  assert.equal(reviewed.state, "resolved");
  assert.deepEqual(reviewed.triage?.evidence, suspect.triage?.evidence);
  await f.invalidate("after");
  const [retracted] = await f.list();
  assert.equal(retracted.state, "open");
  assert.equal(retracted.triage?.recoveredJob, undefined);
  assert.equal(retracted.triage?.affectedNow, 1);
  await f.invalidate("before");
  assert.equal((await f.list())[0].triage?.category, "assertion");
});

test("structured evidence separates locator, retry, setup, cleanup and runner failures from product changes", async (t) => {
  const f = await fixture(t);
  const cases = [
    ["locator", { code: "LOCATOR_NOT_FOUND" }],
    ["locator", { code: "LOCATOR_AMBIGUOUS" }],
    ["flake", { retry: "mixed" }],
    ["review", { retry: true }],
    ["setup", { setup: true }],
    ["cleanup", { cleanup: "incomplete", retry: true }],
    ["infrastructure", { runnerError: true }],
  ] as const;
  for (const [i, [category, options]] of cases.entries()) {
    const project = "scope-" + i;
    await f.run("good-" + i, 10, { project, build: "before" });
    await f.run("bad-" + i, 20, { ...options, project, failed: [1] });
    const item = (await f.list()).find((row) => row.lastJob === "bad-" + i)!;
    assert.deepEqual(fleetIncidentSchema.parse(item), item);
    const triage = item.triage!;
    assert.equal(triage.category, category);
    assert.ok(triage.summary.length > 0 && triage.summary.length <= 240);
    assert.ok(triage.nextAction.length > 0 && triage.nextAction.length <= 240);
    assert.doesNotMatch(JSON.stringify(triage), /private-/);
    if (["setup", "cleanup", "infrastructure"].includes(category)) {
      assert.equal(triage.priority, "high");
      await f.run("recovery-" + i, 30, { project });
      const recovered = (await f.list()).find((row) => row.id === item.id)!;
      assert.equal(recovered.possibleFlake, false);
      assert.equal(recovered.triage?.category, category);
    }
  }
});

test("interruptions finalize staged symptoms and missing coverage without certifying a recovery", async (t) => {
  const f = await fixture(t);
  await f.run("baseline", 10, { shards: [[1, 2, 3, 4]], build: "previous" });
  const { job, plan, complete } = workload("interrupted", 20, {
    failed: [1],
    shards: [[1], [2], [3, 4]],
  });
  await f.db.transaction((tx) => complete(tx, 1));
  job.status = "expired";
  job.shards[1].state = "blocked";
  job.shards[1].worker = "west";
  job.shards[2].state = "cancelled";
  await f.db.transaction((tx) => recordInterrupted(tx, job, plan));
  await f.db.transaction((tx) => recordInterrupted(tx, job, plan));
  const incidents = await f.list();
  assert.equal(incidents.length, 3);
  assert.ok(incidents.every((i) => i.occurrences === 1 && i.state === "open"));
  assert.equal(incidents.find((i) => i.kind === "assertion")?.triage?.category, "assertion");
  const lost = incidents.find((i) => i.kind === "unfinished")!;
  assert.equal(lost.triage?.category, "infrastructure");
  assert.equal(lost.triage?.priority, "high");
  assert.deepEqual(lost.triage?.evidence, { jobId: job.id, worker: "west", shard: 2 });
  assert.equal(incidents.find((i) => i.kind === "deadline")?.affected, 2);
  await f.run("partial", 30, { shards: [[1, 3]] });
  assert.equal((await f.list()).find((i) => i.kind === "deadline")?.state, "open");
  await f.run("complete", 40, { shards: [[1, 2, 3, 4]] });
  assert.ok((await f.list()).every((i) => i.state === "passing"));
});

test("operator reviews reject stale ownership and revision even on the same clock tick", async (t) => {
  const f = await fixture(t);
  await f.run("bad", 10, { failed: [1] });
  const [item] = await f.list();
  const review = (owner: string, expectedOwner: string | null, revision: number) =>
    f.db.transaction((tx) =>
      reviewIncident(
        { ...tx, now: async () => item.updatedAt },
        item.id,
        "bad",
        "assign",
        owner,
        expectedOwner,
        revision,
      ),
    );
  const first = await review("a", null, item.updatedAt);
  assert.ok(first.updatedAt > item.updatedAt);
  await assert.rejects(review("b", null, first.updatedAt), /changed/);
  await assert.rejects(review("b", "a", item.updatedAt), /changed/);
  const second = await review("b", "a", first.updatedAt);
  assert.ok(second.updatedAt > first.updatedAt);
  assert.equal(second.owner, "b");
});

test("clean comparisons are bounded and stale partial coverage cannot elevate an isolated assertion", async (t) => {
  const f = await fixture(t);
  await f.run("full", 10, { build: "good" });
  for (let i = 0; i < 4; i++) await f.run("pilot-" + i, 20 + i, { build: "good", shards: [[2]] });
  await f.run("isolated", 30, { failed: [1] });
  const [first] = await f.list();
  assert.equal(first.triage?.category, "assertion");
  assert.equal(first.triage?.priority, "medium");
  assert.equal(first.triage?.baselineJob, undefined);
  await f.run("isolated-again", 31, { failed: [1] });
  await f.run("third-failure", 32, { failed: [1] });
  const [repeated] = await f.list();
  assert.equal(repeated.triage?.priority, "high");
  assert.equal(repeated.triage?.recurrences, 0);
  assert.equal(repeated.occurrences, 3);
  await f.db.transaction(async (tx) => {
    const keys = await tx.keys("incident:clean:");
    assert.equal(keys.length, 1);
    const data = (await tx.get(keys[0]))!;
    assert.equal(JSON.parse(data).length, 4);
    assert.doesNotMatch(data, /private-|full/);
  });
});
