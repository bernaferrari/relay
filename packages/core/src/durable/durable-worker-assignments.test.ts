import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  DurableWorkerAssignmentContentionError,
  DurableWorkerAssignmentStore,
  durableWorkerAssignmentsPath,
  type DurableWorkerAssignment,
} from "./durable-worker-assignments.js";

function localAndroidTarget(id = "emulator-5554") {
  return {
    schemaVersion: 1 as const,
    kind: "local-device" as const,
    provider: { key: "relay.local.agent-device" as const, scope: "local" as const },
    targetId: id,
    platform: "android" as const,
    identity: { kind: "device-serial" as const, value: id },
  };
}

function localBrowserTarget() {
  return {
    schemaVersion: 1 as const,
    kind: "local-browser" as const,
    provider: { key: "relay.local.browser" as const, scope: "local" as const },
    targetId: "grok-com",
    platform: "browser" as const,
    identity: { kind: "browser-target" as const, value: "grok-com" },
  };
}

function browserLane(fixture: string) {
  return {
    workerId: `local:browser:target:grok-com%23${encodeURIComponent(fixture)}`,
    capacity: 1,
    host: { workerId: "local:browser:host", capacity: 8 },
  };
}

function input(id = "job-1") {
  return {
    id,
    projectId: "project-local",
    executionTarget: localAndroidTarget(),
    lane: {
      workerId: "local:android:target:emulator-5554",
      capacity: 1,
      host: { workerId: "mac-local", capacity: 2 },
    },
    lease: {
      leaseId: "lease-1",
      ownerId: "agent:runner",
      actorId: "agent:runner",
    },
    queuedAt: 1_000,
  };
}

async function withStore(
  operation: (store: DurableWorkerAssignmentStore, path: string) => Promise<void> | void,
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "relay-durable-workers-"));
  const path = durableWorkerAssignmentsPath(root);
  const store = new DurableWorkerAssignmentStore(path);
  try {
    await operation(store, path);
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
}

test("persists queued and running provider-scoped assignments with frozen lease provenance", async () => {
  await withStore((store, path) => {
    const queued = store.queue(input());
    assert.equal(queued.status, "queued");
    assert.equal(
      queued.executionTargetKey,
      '["relay.local.agent-device","local-device","android","device-serial","emulator-5554"]',
    );
    assert.deepEqual(queued.lease, {
      leaseId: "lease-1",
      ownerId: "agent:runner",
      actorId: "agent:runner",
    });

    const running = store.claimRunning("job-1", "server-a", 1_100);
    assert.deepEqual(running.execution, {
      workerInstanceId: "server-a",
      claimedAt: 1_100,
      heartbeatAt: 1_100,
    });
    store.close();

    const reopened = new DurableWorkerAssignmentStore(path);
    try {
      assert.deepEqual(reopened.get("job-1"), running);
    } finally {
      reopened.close();
    }
  });
});

test("only the worker that claimed an assignment can heartbeat, pause, and finish it", async () => {
  await withStore((store) => {
    store.queue(input());
    store.claimRunning("job-1", "server-a", 2_000);
    assert.throws(() => store.heartbeat("job-1", "server-b", 2_100), /owned by another worker/u);
    assert.equal(store.heartbeat("job-1", "server-a", 2_100).execution?.heartbeatAt, 2_100);
    assert.equal(store.setPaused("job-1", "server-a", true, 2_200).status, "paused");
    assert.equal(store.setPaused("job-1", "server-a", false, 2_300).status, "running");
    const terminal = store.finish({
      id: "job-1",
      status: "ok",
      workerInstanceId: "server-a",
      at: 2_400,
    });
    assert.deepEqual(terminal.terminal, { status: "ok", at: 2_400, reason: "job-finished" });
    assert.equal(store.get("job-1")?.status, "ok");
  });
});

test("restart reconciliation fails closed for queued and in-flight work while retaining evidence to recover", async () => {
  await withStore((store, path) => {
    store.queue(input("queued-before-restart"));
    store.queue(input("running-before-restart"));
    store.claimRunning("running-before-restart", "server-before-restart", 3_000);
    store.heartbeat("running-before-restart", "server-before-restart", 3_100);
    store.close();

    const restarted = new DurableWorkerAssignmentStore(path);
    try {
      const reconciliation = restarted.reconcileAfterRestart({
        workerInstanceId: "server-after-restart",
        at: 4_000,
      });
      assert.deepEqual(
        reconciliation.assignments.map((assignment) => [
          assignment.id,
          assignment.status,
          assignment.terminal?.reason,
          assignment.lease?.ownerId,
        ]),
        [
          [
            "queued-before-restart",
            "recovery-required",
            "server-restart-before-dispatch",
            "agent:runner",
          ],
          [
            "running-before-restart",
            "recovery-required",
            "server-restart-during-execution",
            "agent:runner",
          ],
        ],
      );
      assert.equal(
        restarted.reconcileAfterRestart({ workerInstanceId: "server-after-restart", at: 4_100 })
          .assignments.length,
        0,
        "restart reconciliation is idempotent once every active record has a durable verdict",
      );
      const preserved = restarted.get("running-before-restart") as DurableWorkerAssignment;
      assert.equal(preserved.execution?.heartbeatAt, 3_100);
      assert.equal(preserved.executionTarget.targetId, "emulator-5554");
    } finally {
      restarted.close();
    }
  });
});

test("two Relay processes cannot claim the same provider-scoped target concurrently", async () => {
  await withStore((firstStore, path) => {
    const secondStore = new DurableWorkerAssignmentStore(path);
    try {
      firstStore.queue(input("process-a"));
      secondStore.queue(input("process-b"));
      firstStore.claimRunning("process-a", "relay-process-a", 5_000);

      assert.throws(
        () => secondStore.claimRunning("process-b", "relay-process-b", 5_100),
        (error: unknown) =>
          error instanceof DurableWorkerAssignmentContentionError &&
          error.scope === "target" &&
          error.blockingAssignmentId === "process-a",
      );
      assert.equal(secondStore.get("process-b")?.status, "queued");

      firstStore.finish({
        id: "process-a",
        status: "ok",
        workerInstanceId: "relay-process-a",
        at: 5_200,
      });
      assert.equal(
        secondStore.claimRunning("process-b", "relay-process-b", 5_300).status,
        "running",
      );
    } finally {
      secondStore.close();
    }
  });
});

test("two Relay processes respect the lowest frozen host ceiling across distinct targets", async () => {
  await withStore((firstStore, path) => {
    const secondStore = new DurableWorkerAssignmentStore(path);
    try {
      firstStore.queue(input("host-a"));
      secondStore.queue({
        ...input("host-b"),
        executionTarget: localAndroidTarget("emulator-5556"),
        lane: {
          workerId: "local:android:target:emulator-5556",
          capacity: 1,
          host: { workerId: "mac-local", capacity: 1 },
        },
      });
      firstStore.claimRunning("host-a", "relay-process-a", 6_000);

      assert.throws(
        () => secondStore.claimRunning("host-b", "relay-process-b", 6_100),
        (error: unknown) =>
          error instanceof DurableWorkerAssignmentContentionError && error.scope === "host",
      );
      assert.equal(secondStore.get("host-b")?.status, "queued");
    } finally {
      secondStore.close();
    }
  });
});

test("restart quarantine retains the prior execution fence until a fresh reproof releases it", async () => {
  await withStore((store) => {
    store.queue(input("interrupted"));
    store.claimRunning("interrupted", "server-before-restart", 7_000);
    store.reconcileAfterRestart({ workerInstanceId: "server-after-restart", at: 7_100 });
    store.queue(input("fresh-attempt"));

    assert.throws(
      () => store.claimRunning("fresh-attempt", "server-after-restart", 7_200),
      (error: unknown) =>
        error instanceof DurableWorkerAssignmentContentionError &&
        error.scope === "target" &&
        /recovery-required fence/.test(error.message),
    );
    const released = store.releaseRecoveryFence({
      id: "interrupted",
      releasedBy: "agent:operator",
      reproofId: "screen-observation:after-reconnect",
      at: 7_300,
    });
    assert.deepEqual(released.recoveryFenceRelease, {
      releasedAt: 7_300,
      releasedBy: "agent:operator",
      reproofId: "screen-observation:after-reconnect",
    });
    assert.equal(
      store.claimRunning("fresh-attempt", "server-after-restart", 7_400).status,
      "running",
    );
  });
});

test("two grok-com fixture lanes can claim running at the same time", async () => {
  await withStore((store) => {
    store.queue({
      ...input("account-a"),
      executionTarget: localBrowserTarget(),
      lane: browserLane("authfx:a:1"),
    });
    store.queue({
      ...input("account-b"),
      executionTarget: localBrowserTarget(),
      lane: browserLane("authfx:b:1"),
    });
    assert.equal(store.claimRunning("account-a", "relay-process-a", 8_000).status, "running");
    assert.equal(store.claimRunning("account-b", "relay-process-a", 8_100).status, "running");
  });
});

test("a phone serial stays exclusive even when worker ids diverge", async () => {
  await withStore((store) => {
    store.queue({
      ...input("phone-a"),
      lane: { workerId: "legacy-host-a", capacity: 1 },
    });
    store.queue({
      ...input("phone-b"),
      lane: { workerId: "legacy-host-b", capacity: 1 },
    });
    store.claimRunning("phone-a", "relay-process-a", 9_000);
    assert.throws(
      () => store.claimRunning("phone-b", "relay-process-a", 9_100),
      (error: unknown) =>
        error instanceof DurableWorkerAssignmentContentionError && error.scope === "target",
    );
  });
});

const east = "verification-phone:lab-east";
const west = "verification-phone:lab-west";

function phoneJob(id: string, exclusiveResources: string[]) {
  return {
    ...input(id),
    executionTarget: localAndroidTarget(id),
    lane: { workerId: "device-" + id, capacity: 1, exclusiveResources },
  };
}

test("malformed resource lists cannot leave an unreadable durable assignment", async () => {
  await withStore((store) => {
    // Sparse values become null in storage, even though Array.some skips them.
    for (const resources of [new Array<string>(1), ["verification-phone:"]]) {
      assert.throws(() => store.queue(phoneJob("invalid", resources)), /resource/);
      assert.equal(store.get("invalid"), undefined);
    }
    assert.equal(store.queue(phoneJob("valid", [east])).status, "queued");
  });
});

test("a verification phone stays exclusive across worker instances and projects during a pause", async () => {
  await withStore((first, path) => {
    const second = new DurableWorkerAssignmentStore(path);
    try {
      const requested = [east, east];
      first.queue(phoneJob("android", requested));
      requested[0] = west;
      assert.deepEqual(second.get("android")?.lane.exclusiveResources, [east]);
      assert.throws(() => first.queue(phoneJob("android", [west])), /already exists/);
      second.queue({
        ...input("browser"),
        projectId: "other-project",
        executionTarget: localBrowserTarget(),
        lane: { ...browserLane("other"), exclusiveResources: [west, east] },
      });
      second.queue(phoneJob("unrelated", [west]));
      first.claimRunning("android", "worker-a", 2_000);
      const contend = (status: "running" | "paused", at: number) => {
        assert.throws(
          () => second.claimRunning("browser", "worker-b", at),
          (error) => {
            assert.ok(error instanceof DurableWorkerAssignmentContentionError);
            assert.equal(error.scope, "resource");
            assert.equal(error.blockingAssignmentId, "android");
            assert.equal(error.blockingStatus, status);
            assert.doesNotMatch(error.message, /lab-east|lab-west/);
            return true;
          },
        );
        assert.equal(second.get("browser")?.status, "queued");
      };
      contend("running", 2_050);
      first.setPaused("android", "worker-a", true, 2_100);
      contend("paused", 2_200);
      // The blocked request for both phones never acquired the free one.
      assert.equal(second.claimRunning("unrelated", "worker-b", 2_300).status, "running");
      second.finish({ id: "unrelated", workerInstanceId: "worker-b", status: "ok", at: 2_400 });
      first.finish({ id: "android", workerInstanceId: "worker-a", status: "error", at: 2_500 });
      assert.equal(second.claimRunning("browser", "worker-b", 2_600).status, "running");
    } finally {
      second.close();
    }
  });
});

test("an interrupted device keeps its verification phone fenced across restart until reproof", async () => {
  await withStore((store, path) => {
    store.queue(phoneJob("interrupted", [east]));
    store.claimRunning("interrupted", "old-server", 2_000);
    store.setPaused("interrupted", "old-server", true, 2_100);
    store.queue(phoneJob("never-dispatched", [west]));
    store.close();

    const next = new DurableWorkerAssignmentStore(path);
    try {
      next.reconcileAfterRestart({ workerInstanceId: "new-server", at: 3_000 });
      next.queue(phoneJob("replacement", [east]));
      next.queue(phoneJob("independent", [west]));
      assert.equal(next.claimRunning("independent", "new-server", 3_100).status, "running");
      assert.throws(
        () => next.claimRunning("replacement", "new-server", 3_200),
        (error: unknown) =>
          error instanceof DurableWorkerAssignmentContentionError &&
          error.scope === "resource" &&
          error.blockingStatus === "recovery-required" &&
          error.blockingAssignmentId === "interrupted",
      );
      assert.equal(next.get("replacement")?.status, "queued");
      next.releaseRecoveryFence({
        id: "interrupted",
        releasedBy: "human:operator",
        reproofId: "screen-observation:after-recovery",
        at: 3_300,
      });
      assert.equal(next.claimRunning("replacement", "new-server", 3_400).status, "running");
      assert.equal(next.get("interrupted")?.status, "recovery-required");
    } finally {
      next.close();
    }
  });
});

test("an interrupted browser job keeps its recovery verdict but does not block the next run", async () => {
  await withStore((store) => {
    const browserLane = { workerId: "local:browser:target:grok-com", capacity: 1 };
    store.queue({
      ...input("interrupted-browser"),
      executionTarget: localBrowserTarget(),
      lane: browserLane,
    });
    store.claimRunning("interrupted-browser", "server-before-restart", 8_000);
    store.reconcileAfterRestart({ workerInstanceId: "server-after-restart", at: 8_100 });
    store.queue({
      ...input("next-browser"),
      executionTarget: localBrowserTarget(),
      lane: browserLane,
    });

    assert.equal(store.get("interrupted-browser")?.status, "recovery-required");
    assert.equal(
      store.claimRunning("next-browser", "server-after-restart", 8_200).status,
      "running",
    );
  });
});
