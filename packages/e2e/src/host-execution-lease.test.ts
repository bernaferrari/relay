import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { leaseTime, remainingLease, watchAssignment } from "./host-execution-lease.js";
import type { HostRequest } from "./host-http.js";
import { HostError } from "./host-model.js";

function pending<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function harness(
  t: TestContext,
  request: (action: HostRequest["action"]) => Promise<string>,
  timeout = 180000,
) {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: Date.now() });
  const grant = { session: randomUUID(), lease: randomUUID(), jobId: "test", index: 1 };
  const retries: string[] = [];
  const requests: string[] = [];
  const controller = new AbortController();
  async function call<T>(req: HostRequest) {
    requests.push(req.action);
    const state = await request(req.action);
    return { state } as T;
  }
  const assignment = watchAssignment(
    call,
    grant,
    controller.signal,
    leaseTime(),
    Date.now() + timeout,
    () => retries.push("retry"),
  );
  t.after(() => assignment.stop());
  return { assignment, controller, retries, requests };
}

test("clock rollback, workstation sleep and absolute deadlines cannot extend the local authorization", () => {
  const start = { wall: 70000, monotonic: 1000 };
  assert.equal(remainingLease(start, { wall: 0, monotonic: 36000 }, 300000), 0);
  assert.equal(remainingLease(start, { wall: 105000, monotonic: 1001 }, 300000), 0);
  assert.equal(remainingLease(start, { wall: 0, monotonic: 2000 }, 71000), 0);
  assert.equal(remainingLease(start, { wall: 69990, monotonic: 1000 }, 300000), 35000);
});

test("an explicitly denied heartbeat stops the assignment immediately and is never retried", async (t) => {
  const { assignment, retries, requests } = harness(t, async (action) => {
    if (action === "begin") return "running";
    throw new HostError("revoked", 409);
  });
  await assignment.accept(false);
  await assignment.begin();
  t.mock.timers.tick(10000);
  await flush();
  assert.ok(assignment.signal.aborted);
  assert.deepEqual(requests, ["begin", "renew"]);
  assert.deepEqual(retries, []);
});

test("a heartbeat can recover after a temporary transport loss while the original lease remains valid", async (t) => {
  let fail = true;
  const retry = pending<void>();
  const { assignment, retries, requests } = harness(t, async (action) => {
    if (action === "renew") {
      if (fail) {
        fail = false;
        throw new HostError("retry", 503);
      }
      retry.resolve();
    }
    return "running";
  });
  await assignment.accept(false);
  await assignment.begin();
  t.mock.timers.tick(10000);
  await retry.promise;
  await flush();
  assert.equal(assignment.signal.aborted, false);
  assert.deepEqual(requests, ["begin", "renew", "renew"]);
  assert.equal(retries.length, 1);
  t.mock.timers.tick(10000);
  await flush();
  assert.deepEqual(requests, ["begin", "renew", "renew", "renew"]);
});

test("late heartbeat replies cannot resume a worker after its local safety margin", async (t) => {
  const reply = pending<string>();
  const { assignment, requests } = harness(t, async (action) =>
    action === "begin" ? "running" : reply.promise,
  );
  await assignment.accept(false);
  await assignment.begin();
  t.mock.timers.tick(10000);
  await flush();
  t.mock.timers.tick(25000);
  const expired = assignment.signal.aborted;
  reply.resolve("running");
  await flush();
  assert.ok(expired);
  assert.ok(assignment.signal.aborted);
  assert.deepEqual(requests, ["begin", "renew"]);
});

test("a redelivered reservation requires a fresh reserved acknowledgement and cannot resume launched work", async (t) => {
  const { assignment, retries, requests } = harness(t, async () => "running");
  await assert.rejects(assignment.accept(true), /lease lost/);
  await assert.rejects(assignment.begin(), /lease lost/);
  assert.deepEqual(requests, ["renew"]);
  assert.deepEqual(retries, []);
});

test("a delayed activation cannot authorize an expired assignment", async (t) => {
  const reply = pending<string>();
  const { assignment, requests } = harness(t, () => reply.promise, 750);
  await assignment.accept(false);
  const begin = assert.rejects(assignment.begin(), /expired/);
  await flush();
  t.mock.timers.tick(750);
  reply.resolve("running");
  await begin;
  assert.deepEqual(requests, ["begin"]);
  assert.ok(assignment.signal.aborted);
});

test("operator cancellation during renewal backoff prevents the next request", async (t) => {
  const { assignment, retries, requests, controller } = harness(t, async () => {
    throw new HostError("retry", 503);
  });
  const accepted = assert.rejects(assignment.accept(true), /operator stopped/);
  await flush();
  controller.abort(Error("operator stopped"));
  await accepted;
  assert.deepEqual(requests, ["renew"]);
  assert.deepEqual(retries, ["retry"]);
});
