import test from "node:test";
import assert from "node:assert/strict";
import type { FleetJob, FleetWorker } from "./e2e-fleet.js";
import { projectRun } from "./fleet-forecast.js";

const now = 1_800_000_000_000;
function job(count = 40): FleetJob {
  return {
    id: "a",
    digest: "f".repeat(64),
    target: "macOS",
    createdAt: now,
    deadline: now + 10800000,
    status: "queued",
    machines: 5,
    reserveMs: 600000,
    learnedTests: count * 20,
    tests: count * 20,
    shards: Array.from({ length: count }, (_, index) => ({
      index: index + 1,
      state: "queued",
      tests: 20,
      updatedAt: now,
      estimateMs: 1_220_000,
    })),
  };
}
function pool(n: number): FleetWorker[] {
  return Array.from({ length: n }, (_, i) => ({
    id: "mac-" + i,
    online: true,
    seenAt: now,
    targets: ["macOS"],
    draining: false,
    matchingJobs: ["a"],
  }));
}

test("predicts deadline and reserve under the exact 800-test partition", () => {
  const run = job();
  const workers = pool(5);
  assert.deepEqual(projectRun(run, workers, now), {
    state: "on-track",
    planned: 5,
    slots: 5,
    learned: 800,
    remainingMs: 9_760_000,
    finishAt: now + 9_760_000,
    spareMs: 440_000,
    additionalSlots: 0,
    overdueBatches: 0,
  });
  assert.equal(projectRun(run, workers, now + 500000)?.state, "at-risk");
  const lost = projectRun(run, workers.slice(1), now);
  assert.equal(lost?.state, "late");
  assert.equal(lost?.additionalSlots, 1);
  assert.equal(lost?.spareMs, -2_000_000);
  assert.equal(projectRun(run, workers, now + 2000000)?.additionalSlots, null);
  assert.equal(projectRun({ ...run, status: "failed" }, workers, now), undefined);
  delete run.shards[0]!.estimateMs;
  assert.equal(projectRun(run, workers, now), undefined);
});

test("excludes occupied resources, other builds, held workers and offline Macs", () => {
  const workers = pool(7);
  workers[0]!.resources = ["phone"];
  workers[1]!.resources = ["phone"];
  workers[2]!.online = false;
  workers[3]!.quarantined = true;
  workers[4]!.matchingJobs = ["b"];
  workers[5]!.draining = true;
  workers[6]!.jobId = "b";
  const run = job();
  assert.equal(projectRun(run, workers, now)?.slots, 1);
  workers[6]!.resources = ["phone"];
  workers[6]!.targets = ["other"];
  const forecast = projectRun(run, workers, now);
  assert.equal(forecast?.state, "waiting");
  assert.equal(forecast?.finishAt, null);
  assert.equal(forecast?.additionalSlots, 5);
});

test("heartbeats never reset the estimate, draining only releases the current batch", () => {
  const run = job(3);
  run.machines = 1;
  const workers = pool(2);
  Object.assign(run.shards[0]!, {
    state: "running",
    worker: "mac-0",
    startedAt: now,
    updatedAt: now + 600000,
  });
  Object.assign(workers[0]!, { jobId: "a", index: 1, draining: true });
  const partial = projectRun(run, workers, now + 600000);
  assert.equal(partial?.remainingMs, 3060000);
  const overrun = projectRun(run, workers, now + 1500000);
  assert.equal(overrun?.state, "at-risk");
  assert.equal(overrun?.overdueBatches, 1);
  assert.equal(overrun?.remainingMs, 2745000);
  const waiting = projectRun(run, workers.slice(0, 1), now + 600000);
  assert.equal(waiting?.state, "waiting");
  assert.equal(waiting?.additionalSlots, 1);
});

test("uses actual indivisible batches and planned concurrency, never average duration", () => {
  const run = job(5);
  run.machines = 2;
  for (const [i, ms] of [1000, 1000, 2000, 7000, 3000].entries()) run.shards[i]!.estimateMs = ms;
  assert.equal(projectRun(run, pool(4), now)?.remainingMs, 7000);
  run.shards[0]!.estimateMs = 15_000_000;
  assert.equal(projectRun(run, pool(4), now)?.state, "late");
  assert.equal(projectRun(run, pool(4), now)?.additionalSlots, null);
});
