import assert from "node:assert/strict";
import test from "node:test";
import { fingerprint, runnerVersion, type FleetPlan } from "./fleet-plan.js";
import type { Job } from "./host-job.js";
import { openHostStorage } from "./host-storage.js";
import { readTimings, recordTiming, timingProfile } from "./host-timing.js";

const request = { name: "every-window", target: "macOS", projectDigest: fingerprint("same") };
const hash = fingerprint("private case");

test("learn only from the latest five verified runs across builds and never across a restore", async () => {
  const store = await openHostStorage({ sqlite: ":memory:" });
  try {
    await store.transaction(async (tx) => {
      for (const [index, ms] of [9000, 100, 200, 300, 400, 6000].entries()) {
        const { projectDigest, target, name } = request;
        const artifactDigest = fingerprint("build-" + index);
        const plan: FleetPlan = {
          version: 1,
          runner: runnerVersion,
          projectDigest,
          artifactDigest,
          target,
          inventoryDigest: fingerprint("inventory"),
          createdAt: 1000,
          deadline: 20000,
          machines: 1,
          shards: [{ index: 1, ids: ["private case"], estimateMs: 100 }],
        };
        const digest = fingerprint(plan);
        const id = "schedule-" + index;
        const job: Job = {
          id,
          target,
          createdAt: 1000,
          deadline: 20000,
          digest,
          schedule: { name, start: 1000 },
          machines: 1,
          projectDigest,
          artifactDigest,
          tests: 1,
          status: "passed",
          shards: [
            {
              index: 1,
              tests: 1,
              state: "passed",
              priority: 100,
              startedAt: 1000,
              updatedAt: 1000 + ms + 50,
              receipt: {
                planDigest: digest,
                slot: 1,
                artifactDirectory: ".relay/fleet-123456",
                exitCode: 0,
                startedAt: 1000,
                finishedAt: 1000 + ms + 10,
                sha256: fingerprint("report"),
              },
            },
          ],
        };
        await tx.put("job:" + id, JSON.stringify(job));
        await tx.put(
          "checks:" + id + ":" + hash[0],
          JSON.stringify({ [hash]: { passed: true, index: 1, durationMs: ms } }),
        );
        await recordTiming(tx, job, plan);
      }
      const empty = { cases: [], overheadMs: 0 };
      assert.deepEqual(await timingProfile(tx, request), { cases: [[hash, 400]], overheadMs: 50 });
      assert.deepEqual(await timingProfile(tx, request, "new-epoch"), empty);
      assert.deepEqual(await timingProfile(tx, { ...request, name: "another" }), empty);
      assert.deepEqual(
        await timingProfile(tx, { ...request, projectDigest: fingerprint("different") }),
        empty,
      );
      await tx.remove("checks:schedule-4:" + hash[0]);
      assert.deepEqual(await timingProfile(tx, request), { cases: [[hash, 300]], overheadMs: 50 });
    });
  } finally {
    await store.close();
  }
});

test("malformed or ambiguous coordinator estimates cannot enter the plan", async () => {
  for (const sample of [
    null,
    { cases: [], overheadMs: -1 },
    {
      cases: [
        [hash, 1],
        [hash, 2],
      ],
      overheadMs: 1,
    },
    { cases: [["private title", 50]], overheadMs: 10 },
    { cases: [[hash, 86400001]], overheadMs: 0 },
    { cases: [[hash, 0]], overheadMs: 0 },
    { cases: [[hash, 1.5]], overheadMs: 0 },
  ])
    await assert.rejects(
      readTimings(async <T>() => sample as T, request),
      /Invalid scheduling history/,
    );
});
