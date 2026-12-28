import assert from "node:assert/strict";
import { test } from "node:test";
import type { HostRequest } from "./host-http.js";
import { HostError, type HostJob } from "./host-model.js";
import { auditWindows, runSchedule, scheduledJob, waitForHost, windowId } from "./host-schedule.js";
import { defaults as suite } from "./suite.js";

const start = Date.UTC(2026, 11, 27, 0, 0);
const period = 180 * 60000;
const name = "desktop";
function fixture() {
  const jobs = new Map<string, HostJob>();
  function add(at: number) {
    const id = windowId(name, at);
    const job: HostJob = {
      id,
      schedule: { name, start: at },
      createdAt: at + 1,
      deadline: at + period,
      tests: 800,
      status: "passed",
      target: suite.target,
      digest: "hash",
      shards: [],
    };
    jobs.set(id, job);
    return job;
  }
  async function call<T>(request: HostRequest) {
    if (request.action !== "status") throw Error();
    const rows = request.jobId ? [jobs.get(request.jobId)] : [...jobs.values()];
    if (request.jobId && !rows[0]) throw new HostError("Missing.", 404);
    return { now: start + period * 4, jobs: rows, workers: [] } as T;
  }
  return { add, call, jobs };
}

test("the scheduler submits once per UTC window, accepts a lost reply and skips missed windows after sleep", async () => {
  const { add, call } = fixture();
  add(start);
  const controller = new AbortController();
  const planned: number[] = [];
  let now = start + 10000;
  const times = [
    start + period,
    start + period + 60000,
    start + 2 * period + 120000,
    start + 3 * period,
  ];
  await runSchedule({
    name,
    suite,
    call,
    emit: () => {},
    signal: controller.signal,
    clock: () => now,
    pause: async (ms) => {
      assert.ok(ms > 0 && ms <= 30000);
      if (!times.length) controller.abort();
      else now = times.shift()!;
    },
    plan: async (at) => {
      planned.push(at);
      const job = add(at);
      if (at === start + period) throw new HostError("response lost", 503);
      return job;
    },
  });
  assert.deepEqual(planned, [start + period, start + period * 3]);
  const audit = await auditWindows(call, name, suite, 4);
  assert.equal(audit.healthy, false);
  assert.deepEqual(
    audit.windows.map((w) => w.status),
    ["passed", "missing", "passed", "passed"],
  );
  assert.equal((await waitForHost(call, windowId(name, start))).status, "passed");
  await assert.rejects(auditWindows(call, name, suite, 57), /56/);
});

test("a manual or mismatched run with the scheduled name cannot satisfy the audit", async () => {
  const { add, call } = fixture();
  const job = add(start);
  await assert.rejects(
    scheduledJob(call, name, { ...suite, minimumTests: 801 }, start),
    /selection/,
  );
  await assert.rejects(
    scheduledJob(call, name, { ...suite, selectionDigest: "a".repeat(64) }, start),
    /selection/,
  );
  delete job.schedule;
  await assert.rejects(scheduledJob(call, name, suite, start), /schedule/);
});

test("unconfirmed submissions and unavailable coordinators fail closed", async () => {
  const { call } = fixture();
  await assert.rejects(
    runSchedule({
      call,
      name,
      suite,
      clock: () => start,
      emit: () => {},
      signal: new AbortController().signal,
      plan: async () => {
        throw new HostError("unavailable", 503);
      },
    }),
    /unavailable/,
  );
  await assert.rejects(
    scheduledJob(
      async () => {
        throw new HostError("denied", 403);
      },
      name,
      suite,
      start,
    ),
    /denied/,
  );
});
