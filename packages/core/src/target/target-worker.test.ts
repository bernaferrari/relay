import assert from "node:assert/strict";
import test from "node:test";
import { TargetWorkerScheduler, defaultTargetWorkerAssignment } from "./target-worker.js";

function deferred() {
  let resolve!: () => void;
  return {
    promise: new Promise<void>((done) => {
      resolve = done;
    }),
    resolve,
  };
}

test("runs independent targets up to worker capacity while serializing one target", async () => {
  const scheduler = new TargetWorkerScheduler();
  const first = deferred();
  const second = deferred();
  const duplicate = deferred();
  const started: string[] = [];

  scheduler.enqueue({
    id: "a",
    workerId: "worker",
    targetId: "phone-a",
    capacity: 2,
    run: async () => {
      started.push("a");
      await first.promise;
    },
  });
  scheduler.enqueue({
    id: "b",
    workerId: "worker",
    targetId: "phone-b",
    capacity: 2,
    run: async () => {
      started.push("b");
      await second.promise;
    },
  });
  scheduler.enqueue({
    id: "a-again",
    workerId: "worker",
    targetId: "phone-a",
    capacity: 2,
    run: async () => {
      started.push("a-again");
      await duplicate.promise;
    },
  });

  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(started, ["a", "b"]);
  assert.deepEqual(scheduler.statuses(), [
    {
      workerId: "worker",
      capacity: 2,
      active: 2,
      queued: 1,
      activeTargets: ["phone-a", "phone-b"],
      queuedTargets: ["phone-a"],
    },
  ]);

  first.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(started, ["a", "b", "a-again"]);
  second.resolve();
  duplicate.resolve();
});

const east = "verification-phone:lab-east";
const west = "verification-phone:lab-west";

function work(id: string, exclusiveResources: string[], run: () => Promise<void>) {
  return {
    id,
    workerId: "worker-" + id,
    targetId: "target-" + id,
    capacity: 1,
    exclusiveResources,
    run,
  };
}

test("a staged verification phone stays reserved through a pause and releases on failure", async () => {
  const scheduler = new TargetWorkerScheduler();
  const resume = deferred();
  const started: string[] = [];
  const ownerResources = [east];
  const waitingResources = [west, east];
  const freeResources: string[] = [];
  const staged = scheduler.stageBatch([
    work("owner", ownerResources, async () => {
      started.push("owner");
      await resume.promise;
      throw new Error("verification cancelled");
    }),
    work("waiting", waitingResources, async () => {
      started.push("waiting");
    }),
    work("independent", [west], async () => {
      started.push("independent");
    }),
    work("no-phone", freeResources, async () => {
      started.push("no-phone");
    }),
  ]);
  // Neither a changed request nor a caller adding to an initially empty list
  // should alter the resources the scheduler validated at staging time.
  ownerResources[0] = west;
  waitingResources.length = 0;
  freeResources.push(east);
  assert.deepEqual(started, []);
  staged.dispatch();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(started, ["owner", "independent", "no-phone"]);
  const waiting = scheduler.statuses().find((s) => s.workerId === "worker-waiting");
  assert.equal(waiting?.active, 0);
  assert.equal(waiting?.queued, 1);
  resume.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(started, ["owner", "independent", "no-phone", "waiting"]);
  assert.ok(scheduler.statuses().every((s) => s.active === 0 && s.queued === 0));
});

test("a synchronous launch exception cannot strand the verification phone or the rest of a batch", async () => {
  const scheduler = new TargetWorkerScheduler();
  const started: string[] = [];
  scheduler.enqueueBatch([
    work("launch", [east], () => {
      started.push("launch");
      throw new Error("launch failed before the first await");
    }),
    work("next", [east], async () => {
      started.push("next");
    }),
  ]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(started, ["launch", "next"]);
  assert.ok(scheduler.statuses().every((s) => s.active === 0 && s.queued === 0));
});

test("an invalid resource rejects the entire batch before the first dispatch", async () => {
  const scheduler = new TargetWorkerScheduler();
  const started: string[] = [];
  const run = async () => {
    started.push("started");
  };
  assert.throws(
    () =>
      scheduler.enqueueBatch([
        work("valid", [east], run),
        work("invalid", ["verification-phone:"], run),
      ]),
    /resource/,
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(started, []);
  assert.deepEqual(scheduler.statuses(), []);
});

test("rejects an invalid batch before any earlier target starts", async () => {
  const scheduler = new TargetWorkerScheduler();
  const started: string[] = [];
  assert.throws(
    () =>
      scheduler.enqueueBatch([
        {
          id: "valid-first",
          workerId: "worker",
          targetId: "phone-a",
          capacity: 1,
          run: async () => {
            started.push("valid-first");
          },
        },
        {
          id: "invalid-second",
          workerId: "worker",
          targetId: "",
          capacity: 1,
          run: async () => undefined,
        },
      ]),
    /explicit target/u,
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(started, []);
  assert.deepEqual(scheduler.statuses(), []);
});

test("stages a validated batch without dispatching until its durable owner commits", async () => {
  const scheduler = new TargetWorkerScheduler();
  const started: string[] = [];
  const staged = scheduler.stageBatch([
    {
      id: "durable-campaign-cell",
      workerId: "worker",
      targetId: "phone-a",
      capacity: 1,
      host: { workerId: "host-a", capacity: 1 },
      run: async () => {
        started.push("durable-campaign-cell");
      },
    },
  ]);

  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(started, []);
  assert.deepEqual(scheduler.statuses(), [
    {
      workerId: "worker",
      capacity: 1,
      active: 0,
      queued: 1,
      activeTargets: [],
      queuedTargets: ["phone-a"],
      host: { workerId: "host-a", capacity: 1, active: 0, queued: 1 },
    },
  ]);

  staged.dispatch();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(started, ["durable-campaign-cell"]);
});

test("staged policy prevents a concurrent incompatible enqueue before dispatch", () => {
  const scheduler = new TargetWorkerScheduler();
  const staged = scheduler.stageBatch([
    {
      id: "campaign-a",
      workerId: "worker",
      targetId: "phone-a",
      capacity: 1,
      host: { workerId: "host-a", capacity: 1 },
      run: async () => undefined,
    },
  ]);

  assert.throws(
    () =>
      scheduler.enqueue({
        id: "conflicting-work",
        workerId: "worker",
        targetId: "phone-b",
        capacity: 1,
        host: { workerId: "host-b", capacity: 1 },
        run: async () => undefined,
      }),
    /cannot change host capacity policy/u,
  );
  staged.rollback();
});

test("gives each physical target its own local execution lane", () => {
  assert.deepEqual(defaultTargetWorkerAssignment({ targetId: "a", platform: "ios" }), {
    workerId: "local:ios:target:a",
    targetId: "a",
    capacity: 1,
  });
  assert.deepEqual(defaultTargetWorkerAssignment({ targetId: "b", platform: "android" }), {
    workerId: "local:android:target:b",
    targetId: "b",
    capacity: 1,
  });
  assert.deepEqual(
    defaultTargetWorkerAssignment({
      targetId: "grok-web#authfx:member:2",
      platform: "browser",
    }),
    {
      workerId: "local:browser:target:grok-web%23authfx%3Amember%3A2",
      targetId: "grok-web#authfx:member:2",
      capacity: 1,
      host: { workerId: "local:browser:host", capacity: 8 },
    },
  );
  assert.deepEqual(
    defaultTargetWorkerAssignment({
      targetId: "same-text-as-local-serial",
      platform: "ios",
      provider: { key: "example.device-farm", scope: "remote" },
    }),
    {
      workerId: "remote:example.device-farm:ios:target:same-text-as-local-serial",
      targetId: "same-text-as-local-serial",
      capacity: 1,
    },
  );
  assert.deepEqual(
    defaultTargetWorkerAssignment({
      targetId: "ipad-b",
      platform: "ios",
      workerId: "mac-xcode",
      workerCapacity: 2,
    }),
    {
      workerId: "local:ios:target:ipad-b",
      targetId: "ipad-b",
      capacity: 1,
      host: { workerId: "mac-xcode", capacity: 2 },
    },
  );
});

test("runs two default iOS target lanes concurrently", async () => {
  const scheduler = new TargetWorkerScheduler();
  const first = deferred();
  const second = deferred();
  const started: string[] = [];
  const left = defaultTargetWorkerAssignment({ targetId: "ipad-a", platform: "ios" });
  const right = defaultTargetWorkerAssignment({ targetId: "ipad-b", platform: "ios" });

  scheduler.enqueue({
    id: "ipad-a",
    ...left,
    run: async () => {
      started.push("ipad-a");
      await first.promise;
    },
  });
  scheduler.enqueue({
    id: "ipad-b",
    ...right,
    run: async () => {
      started.push("ipad-b");
      await second.promise;
    },
  });

  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(started, ["ipad-a", "ipad-b"]);
  first.resolve();
  second.resolve();
});

test("runs three browser account lanes concurrently under the host ceiling", async () => {
  const scheduler = new TargetWorkerScheduler();
  const gates = [deferred(), deferred(), deferred()];
  const started: string[] = [];
  for (const account of ["a", "b", "c"] as const) {
    const assignment = defaultTargetWorkerAssignment({
      targetId: `grok-web#authfx:${account}:1`,
      platform: "browser",
    });
    scheduler.enqueue({
      id: account,
      ...assignment,
      run: async () => {
        started.push(account);
        await gates[["a", "b", "c"].indexOf(account)]!.promise;
      },
    });
  }
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(started, ["a", "b", "c"]);
  for (const gate of gates) gate.resolve();
});

test("applies an explicit host ceiling across independent target lanes", async () => {
  const scheduler = new TargetWorkerScheduler();
  const first = deferred();
  const second = deferred();
  const started: string[] = [];
  const left = defaultTargetWorkerAssignment({
    targetId: "ipad-a",
    platform: "ios",
    hostWorkerId: "mac-xcode",
    hostWorkerCapacity: 1,
  });
  const right = defaultTargetWorkerAssignment({
    targetId: "ipad-b",
    platform: "ios",
    hostWorkerId: "mac-xcode",
    hostWorkerCapacity: 1,
  });

  scheduler.enqueue({
    id: "ipad-a",
    ...left,
    run: async () => {
      started.push("ipad-a");
      await first.promise;
    },
  });
  scheduler.enqueue({
    id: "ipad-b",
    ...right,
    run: async () => {
      started.push("ipad-b");
      await second.promise;
    },
  });

  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(started, ["ipad-a"]);
  assert.deepEqual(scheduler.statuses(), [
    {
      workerId: "local:ios:target:ipad-a",
      capacity: 1,
      active: 1,
      queued: 0,
      activeTargets: ["ipad-a"],
      queuedTargets: [],
      host: { workerId: "mac-xcode", capacity: 1, active: 1, queued: 1 },
    },
    {
      workerId: "local:ios:target:ipad-b",
      capacity: 1,
      active: 0,
      queued: 1,
      activeTargets: [],
      queuedTargets: ["ipad-b"],
      host: { workerId: "mac-xcode", capacity: 1, active: 1, queued: 1 },
    },
  ]);

  first.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(started, ["ipad-a", "ipad-b"]);
  second.resolve();
});
