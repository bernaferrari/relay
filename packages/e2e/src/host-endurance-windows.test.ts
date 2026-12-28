import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { fingerprint, runnerVersion, sha, type FleetPlan } from "./fleet-plan.js";
import type { HostCall } from "./host-http.js";
import type { HostClaim, HostJob } from "./host-model.js";
import { hostCoordinator } from "./host-queue.js";
import { auditWindows, runSchedule, windowId } from "./host-schedule.js";
import { openHostStorage, type HostStorage } from "./host-storage.js";
import { defaults } from "./suite.js";

const suite = {
  ...defaults,
  target: "macOS",
  minimumTests: 800,
  periodMinutes: 180,
  offsetMinutes: 0,
  batch: 20,
};
const period = suite.periodMinutes * 60000;
const machines = 5;
const pins = {
  target: suite.target,
  projectDigest: sha("synthetic-project"),
  artifactDigest: sha("synthetic-app"),
};
const batches = Array.from({ length: suite.minimumTests / suite.batch }, (_, i) => ({
  index: i + 1,
  ids: Array.from({ length: suite.batch }, (_, j) => "offline-" + (i * suite.batch + j)),
  estimateMs: 20000,
}));

// These are synthetic runner receipts and a virtual clock, never desktop timings.
// Real queue, lease, scheduling, evidence and audit code handles the full load.
function completion(claim: HostClaim, startedAt: number, finishedAt: number) {
  const { jobId, index, digest, slot } = claim;
  const report = Buffer.from(
    JSON.stringify({
      schemaVersion: "report-1",
      run: {
        id: jobId + "-" + index,
        runner: { name: "e2e", version: runnerVersion },
        startedAt: new Date(startedAt).toISOString(),
        finishedAt: new Date(finishedAt).toISOString(),
        targets: [{ id: suite.target }],
        shard: { index, total: batches.length },
        status: "passed",
        exitCode: 0,
        errors: [],
        results: batches[index - 1]!.ids.map((id) => ({
          id,
          kind: "test",
          targetId: suite.target,
          titlePath: ["Synthetic case"],
          file: "offline.e2e.ts",
          selected: true,
          status: "passed",
          attempts: [
            {
              status: "passed",
              cleanup: "complete",
              durationMs: 1000,
              secondaryErrors: [],
              steps: [],
            },
          ],
        })),
      },
    }),
  );
  return {
    report,
    receipt: {
      slot,
      startedAt,
      finishedAt,
      planDigest: digest,
      exitCode: 0,
      sha256: sha(report),
      artifactDirectory: ".relay/fleet-123456",
    },
  };
}

test("five virtual workers complete 800-case windows through the scheduler, queue, evidence checks and audit", async (t) => {
  const windows = Number(process.env.RELAY_HOST_TEST_WINDOWS ?? 2);
  assert.ok(Number.isInteger(windows) && windows >= 1 && windows <= 56);
  const db = await openHostStorage({ sqlite: ":memory:" });
  t.after(() => db.close());
  const first = Date.UTC(2026, 0, 1);
  let now = first;
  const timed: HostStorage = {
    ...db,
    transaction: (fn) => db.transaction((tx) => fn({ ...tx, now: async () => now })),
  };
  const workers = Array.from({ length: machines }, (_, i) => ({
    id: "machine-" + i,
    session: randomUUID(),
    targets: [suite.target],
  }));
  const dispatch = hostCoordinator(timed, workers);
  const call: HostCall = async <T>(request: Parameters<HostCall>[0]) =>
    (await dispatch(undefined, request)) as T;
  const name = "accelerated";
  const abort = new AbortController();
  let submitted = 0,
    launches = 0,
    active = "";
  async function execute(jobId: string) {
    const seen = new Set<number>();
    while (seen.size < batches.length) {
      const startedAt = now;
      const grants = await Promise.all(
        workers.map(async ({ id, session }) => {
          const response = (await dispatch(id, { action: "poll", session, pins })) as {
            state: string;
            claim: HostClaim;
          };
          assert.equal(response.state, "claimed");
          const { claim } = response;
          assert.equal(claim.jobId, jobId);
          assert.ok(!seen.has(claim.index));
          seen.add(claim.index);
          const ticket = { jobId, session, index: claim.index, lease: claim.lease };
          await dispatch(id, { action: "begin", ...ticket });
          launches++;
          return { id, ticket, claim };
        }),
      );
      assert.equal(new Set(grants.map((g) => g.claim.slot)).size, machines);
      now += 20000;
      await Promise.all(
        grants.map(async ({ id, ticket, claim }) => {
          const payload = completion(claim, startedAt, now);
          const finish = () => dispatch(id, { action: "finish", ...ticket }, payload);
          assert.deepEqual(await finish(), { state: "passed" });
          if (claim.index === 1) assert.deepEqual(await finish(), { state: "passed" });
        }),
      );
    }
  }
  await runSchedule({
    name,
    suite,
    call,
    signal: abort.signal,
    clock: () => now,
    emit: () => {},
    plan: async (start) => {
      assert.equal(start, first + submitted * period);
      const plan: FleetPlan = {
        version: 1,
        runner: runnerVersion,
        ...pins,
        inventoryDigest: sha("inventory"),
        createdAt: now,
        deadline: start + period,
        machines,
        shards: batches,
      };
      const jobId = windowId(name, start);
      const request = {
        action: "submit" as const,
        jobId,
        plan,
        digest: fingerprint(plan),
        schedule: { name, start },
      };
      const job = await call<HostJob>(request);
      assert.deepEqual(await call(request), job);
      active = jobId;
      submitted++;
      return job;
    },
    pause: async () => {
      assert.ok(active);
      await execute(active);
      active = "";
      now = first + submitted * period;
      if (submitted === windows) abort.abort();
    },
  });
  const audit = await auditWindows(call, name, suite, windows);
  assert.equal(audit.healthy, true);
  assert.equal(launches, windows * batches.length);
  assert.equal(
    audit.windows.reduce((sum, w) => sum + w.tests, 0),
    windows * suite.minimumTests,
  );
  t.diagnostic(
    windows + " accelerated three-hour windows, " + launches + " verified batch launches",
  );
});
