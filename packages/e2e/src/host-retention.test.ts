import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import { fingerprint, runnerVersion, sha, type FleetPlan } from "./fleet-plan.js";
import type { HostClaim, HostSnapshot } from "./host-model.js";
import { hostCoordinator } from "./host-queue.js";
import { pruneEvidence } from "./host-retention.js";
import { openHostStorage, type HostStorage, type HostTransaction } from "./host-storage.js";

const none = { eligible: 0, deleted: 0, more: false };
const pins = { target: "macOS", projectDigest: sha("project"), artifactDigest: sha("build") };

async function fixture(t: TestContext) {
  const db = await openHostStorage({ sqlite: ":memory:" });
  t.after(() => db.close());
  let clock = 1800000000000;
  const timed: HostStorage = {
    ...db,
    transaction: (fn) => db.transaction((tx) => fn({ ...tx, now: async () => clock })),
  };
  const call = hostCoordinator(timed, [{ id: "mac", targets: [pins.target] }]);
  const session = randomUUID();
  async function complete(id: string, reused?: string) {
    const createdAt = clock;
    const plan: FleetPlan = {
      ...pins,
      version: 1,
      runner: runnerVersion,
      machines: 1,
      createdAt,
      deadline: clock + 10000,
      inventoryDigest: sha("inventory"),
      shards: [1, 2].map((index) => ({ index, ids: ["test-" + index], estimateMs: 10 })),
    };
    const digest = fingerprint(plan);
    await call(undefined, { action: "submit", jobId: id, plan, digest });
    for (const part of plan.shards) {
      const { claim } = (await call("mac", { action: "poll", session, pins })) as {
        claim: HostClaim;
      };
      const { jobId, index, lease } = claim;
      assert.equal(index, part.index);
      const ticket = { session, jobId, index, lease };
      await call("mac", { ...ticket, action: "begin" });
      const startedAt = clock;
      clock += 10;
      const report = Buffer.from(
        JSON.stringify({
          schemaVersion: "report-1",
          run: {
            id: reused ?? id + "-" + index,
            runner: { name: "e2e", version: runnerVersion },
            startedAt: new Date(startedAt).toISOString(),
            finishedAt: new Date(clock).toISOString(),
            targets: [{ id: plan.target }],
            shard: { index, total: 2 },
            status: "passed",
            exitCode: 0,
            errors: [],
            results: [
              {
                id: part.ids[0],
                kind: "test",
                targetId: plan.target,
                titlePath: ["case"],
                file: "suite.ts",
                selected: true,
                status: "passed",
                attempts: [
                  {
                    status: "passed",
                    cleanup: "complete",
                    durationMs: 1,
                    secondaryErrors: [],
                    steps: [],
                  },
                ],
              },
            ],
          },
        }),
      );
      const receipt = {
        slot: claim.slot,
        artifactDirectory: ".relay/fleet-123456",
        startedAt,
        finishedAt: clock,
        planDigest: digest,
        exitCode: 0,
        sha256: sha(report),
      };
      const result = await call("mac", { ...ticket, action: "finish" }, { receipt, report });
      assert.deepEqual(result, { state: reused ? "blocked" : "passed" });
      if (reused) break;
    }
    return clock++;
  }
  const snapshot = () =>
    timed.transaction(async (tx) => {
      const records = new Map<string, string>();
      for (const key of await tx.keys("")) records.set(key, (await tx.get(key))!);
      return records;
    });
  return {
    call,
    complete,
    snapshot,
    now: () => clock,
    transaction: timed.transaction,
    prune: (before = clock, confirmed?: boolean) =>
      timed.transaction((tx) => pruneEvidence(tx, before, confirmed)),
    status: async (jobId: string) =>
      ((await call(undefined, { action: "status", jobId })) as HostSnapshot).jobs[0]!,
  };
}

test("preview is read-only and each confirmation removes at most one complete job's validated reports", async (t) => {
  const q = await fixture(t);
  const first = await q.complete("alpha");
  const last = await q.complete("beta");
  const original = await q.snapshot();
  for (const cutoff of [0, -1, 1.5, NaN, Infinity, q.now() + 1])
    await assert.rejects(q.prune(cutoff, true), /cutoff/);
  assert.deepEqual(await q.prune(first, true), none);
  assert.deepEqual(await q.prune(last), { eligible: 1, deleted: 0, more: false });
  assert.deepEqual(await q.prune(), { eligible: 1, deleted: 0, more: true });
  assert.deepEqual(await q.prune(q.now(), "true" as unknown as boolean), {
    eligible: 1,
    deleted: 0,
    more: true,
  });
  assert.deepEqual(await q.snapshot(), original);
  assert.deepEqual(await q.prune(q.now(), true), { eligible: 1, deleted: 1, more: true });
  const expected = new Map(original);
  expected.delete("report:alpha:1");
  expected.delete("report:alpha:2");
  const job = JSON.parse(original.get("job:alpha")!);
  expected.set("job:alpha", JSON.stringify({ ...job, prunedAt: q.now() }));
  assert.deepEqual(await q.snapshot(), expected);
  assert.deepEqual(await q.prune(q.now(), true), { eligible: 1, deleted: 1, more: false });
  assert.deepEqual(await q.prune(q.now(), true), none);
  assert.equal((await q.status("alpha")).status, "passed");
  assert.equal((await q.status("alpha")).prunedAt, q.now());
  assert.deepEqual(
    (await q.status("alpha")).shards.map((s) => s.passedTests),
    [1, 1],
  );
  await assert.rejects(q.call(undefined, { action: "manifest", jobId: "alpha" }), { status: 410 });
  await assert.rejects(q.call(undefined, { action: "evidence", jobId: "alpha", index: 1 }), {
    status: 410,
  });
  const digest = (await q.status("alpha")).digest;
  await assert.rejects(q.call(undefined, { action: "cases", jobId: "alpha", index: 1, digest }), {
    status: 410,
  });
  await assert.rejects(
    q.call(undefined, { action: "rerun", jobId: "alpha", digest, requestId: randomUUID() }),
    { status: 409 },
  );
  await q.complete("replay", "alpha-1");
  assert.equal((await q.status("alpha")).status, "blocked");
  assert.deepEqual(
    (await q.status("alpha")).shards.map((s) => s.passedTests),
    [undefined, 1],
  );
  assert.equal((await q.status("replay")).shards[0]?.state, "blocked");
});

test("old journals can omit counts and contradictory totals never become a trusted summary", async (t) => {
  const q = await fixture(t);
  await q.complete("legacy");
  const saved = JSON.parse((await q.snapshot()).get("job:legacy")!);
  for (const passedTests of [-1, 0, 0.5, 2, "1", null, undefined]) {
    saved.shards[0].passedTests = passedTests;
    await q.transaction((tx) => tx.put("job:legacy", JSON.stringify(saved)));
    const snapshot = await q.status("legacy");
    assert.equal(snapshot.status, "passed");
    assert.equal(snapshot.shards[0]?.passedTests, undefined);
    assert.equal(snapshot.shards[1]?.passedTests, 1);
    if (passedTests !== undefined) await assert.rejects(q.prune(), /Inconsistent evidence/);
  }
  assert.deepEqual(await q.prune(q.now(), true), { eligible: 1, deleted: 1, more: false });
});

test("active, held, incomplete and non-passing records stay protected even if other metadata indicates a clean finish", async (t) => {
  const q = await fixture(t);
  await q.complete("run");
  const original = await q.snapshot();
  const job = JSON.parse(original.get("job:run")!);
  const skip = async (key: string, value: unknown) => {
    await q.transaction(async (tx) => {
      await tx.put(key, JSON.stringify(value));
      assert.deepEqual(await pruneEvidence(tx, q.now(), true), none);
      const old = original.get(key);
      if (old === undefined) await tx.remove(key);
      else await tx.put(key, old);
    });
    assert.deepEqual(await q.snapshot(), original);
  };
  for (const status of ["running", "queued", "blocked", "failed", "cancelled", "expired"])
    await skip("job:run", { ...job, status });
  const [first, last] = job.shards;
  for (const change of [
    { state: "blocked", reason: "Upstream execution ID reused." },
    { state: "failed" },
    { state: "reserved" },
    { receipt: undefined },
    { expires: q.now() + 1000 },
    { reason: "held" },
    { index: 1 },
    { updatedAt: null },
  ])
    await skip("job:run", { ...job, shards: [first, { ...last, ...change }] });
  await skip("job:run", { ...job, shards: [] });
  await skip("worker:mac", { active: { jobId: "run", quarantined: true } });
  await skip("worker:mac", { active: { jobId: "run" } });
  await skip("live:run", 1);
  await skip("incident:pending:run", {});
  await skip("events:run", [{ action: "held" }]);
  await skip("events:run", [{ action: "invalidated" }]);
});

test("corruption in a later shard stops the entire batch and storage errors roll back the pruning marker", async (t) => {
  const q = await fixture(t);
  await q.complete("run");
  const original = await q.snapshot();
  const damaged = async (key: string, value?: string) => {
    await q.transaction((tx) => (value === undefined ? tx.remove(key) : tx.put(key, value)));
    const before = await q.snapshot();
    await assert.rejects(q.prune(), /Inconsistent evidence/);
    await assert.rejects(q.prune(q.now(), true), /Inconsistent evidence/);
    assert.deepEqual(await q.snapshot(), before);
    await q.transaction((tx) => tx.put(key, original.get(key)!));
  };
  const key = "report:run:2";
  await damaged(key);
  await damaged(key, original.get(key) + "!");
  await damaged(key, original.get("report:run:1"));
  await damaged("execution:" + sha("run-2"), JSON.stringify({ id: "other", index: 2 }));
  await damaged("plan:run", "{}");
  const job = JSON.parse(original.get("job:run")!);
  await damaged("job:run", JSON.stringify({ ...job, shards: job.shards.slice(0, 1) }));
  job.shards[1].receipt.sha256 = sha("changed");
  await damaged("job:run", JSON.stringify(job));
  const fail: HostTransaction["put"] = async () => {
    throw Error("write failed");
  };
  await assert.rejects(
    q.transaction((tx) => pruneEvidence({ ...tx, put: fail }, q.now(), true)),
    /write failed/,
  );
  assert.deepEqual(await q.snapshot(), original);
});
