import { test } from "node:test";
import assert from "node:assert/strict";
import { defaults } from "@relay/protocol/desktop-suite";
import { checkFleet } from "./host-doctor.js";
import type { HostCall } from "./host-http.js";
import type { HostWorker } from "./host-model.js";

const suite = { ...defaults, minimumTests: 800 };
const workers: HostWorker[] = Array.from({ length: 5 }, (_, i) => ({
  id: "mac-" + i,
  targets: [suite.target],
  seenAt: 1234,
  online: true,
  draining: false,
}));
function status(pool: HostWorker[], extra: unknown = {}): HostCall {
  return async <T>(req: Parameters<HostCall>[0]) => {
    assert.deepEqual(req, { action: "status" });
    return {
      access: "viewer",
      workers: pool,
      jobs: [],
      incidents: [],
      now: 1244,
      ...Object(extra),
    } as T;
  };
}
test("doctor models the suite floor with a viewer and does not acquire hardware", async () => {
  const report = await checkFleet(status(workers), suite, 5);
  assert.equal(report.fits, true);
  assert.equal(report.fitsWithOneOffline, false);
  assert.equal(report.slots, 5);
  assert.equal(report.batches, 40);
  assert.equal(report.estimateSeconds, 10360);
  assert.equal(report.spareSeconds, 440);
  assert.deepEqual(report.unavailable, []);
});
test("doctor accounts for held resources across targets and limits one shared receiver to one worker", async () => {
  const pool = workers.map((w) => ({ ...w, resources: ["phone"] }));
  const report = await checkFleet(status(pool), suite, 5);
  assert.equal(report.fits, false);
  assert.equal(report.slots, 1);
  assert.deepEqual(report.shared, ["phone"]);
  assert.equal(report.unavailable.length, 4);
  const held = {
    ...pool[0]!,
    targets: ["mobile"],
    id: "mobile",
    jobId: "last",
    quarantined: true,
    online: false,
  };
  const blocked = await checkFleet(status([...pool, held]), suite, 5);
  assert.equal(blocked.slots, 0);
  assert.equal(blocked.estimateSeconds, null);
  assert.equal(blocked.unavailable[0]?.state, "waiting");
  assert.equal(blocked.eligible, 5);
  assert.equal(blocked.fits, false);
});
test("doctor never inflates capacity from malformed or ambiguous status", async () => {
  await assert.rejects(checkFleet(status([...workers, workers[0]!]), suite, 5), /duplicate/);
  for (const extra of [
    { access: "worker" },
    { now: -1 },
    { secrets: "private" },
    { workers: null },
  ])
    await assert.rejects(
      checkFleet(status(workers, extra), suite, 5),
      /Unexpected coordinator status/,
    );
  await assert.rejects(checkFleet(status(workers), suite, 129), /128/);
});
