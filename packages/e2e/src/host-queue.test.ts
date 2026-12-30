import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fingerprint, runnerVersion, sha, type FleetPlan } from "./fleet-plan.js";
import {
  HostError,
  workerLeaseMs,
  type Enrollment,
  type HostAction,
  type HostClaim,
  type HostSnapshot,
  type HostTicket,
} from "./host-model.js";
import { hostCoordinator } from "./host-queue.js";
import { openHostStorage, type HostStorage } from "./host-storage.js";

const start = 1_800_000_000_000;
const pins = { target: "macOS", projectDigest: sha("project"), artifactDigest: sha("build") };
const members: Enrollment[] = [
  { id: "west", targets: [pins.target], resources: ["account-one"] },
  { id: "east", targets: [pins.target], resources: ["account-one"] },
  { id: "south", targets: [pins.target], resources: ["account-two"] },
];
function plan(count = 1, machines = 2): FleetPlan {
  return {
    version: 1,
    runner: runnerVersion,
    ...pins,
    inventoryDigest: sha("inventory-" + count),
    createdAt: start,
    deadline: start + 600000,
    machines,
    shards: Array.from({ length: count }, (_, i) => ({
      index: i + 1,
      ids: ["case-" + i],
      estimateMs: 1000 + i,
    })),
  };
}
async function fixture(t: TestContext) {
  const database = await openHostStorage({ sqlite: ":memory:" });
  t.after(() => database.close());
  let clock = start;
  const coordinator = (db = database, enrollment = members) => {
    const timed: HostStorage = {
      ...db,
      transaction: (fn) => db.transaction((tx) => fn({ ...tx, now: async () => clock })),
    };
    return hostCoordinator(timed, enrollment);
  };
  const run = coordinator();
  const admin = (action: HostAction) => run(undefined, action);
  const sessions = { west: randomUUID(), east: randomUUID(), south: randomUUID() };
  type Name = keyof typeof sessions;
  function worker(id: Name, session: string = sessions[id]) {
    async function poll() {
      return (await run(id, { action: "poll", session, pins })) as {
        state: string;
        claim?: HostClaim;
      };
    }
    return {
      poll,
      async claim() {
        const result = await poll();
        assert.equal(result.state, "claimed");
        assert.ok(result.claim);
        return result.claim;
      },
      leave: () => run(id, { action: "leave", session }),
      act: (
        action: "begin" | "renew" | "abandon" | "finish",
        { jobId, index, lease }: HostTicket,
      ) => run(id, { action, jobId, index, lease, session }),
    };
  }
  return {
    admin,
    run,
    coordinator,
    database,
    worker,
    submit: (jobId = "run", p = plan()) =>
      admin({ action: "submit", jobId, plan: p, digest: fingerprint(p) }),
    snapshot: async (jobId?: string) => (await admin({ action: "status", jobId })) as HostSnapshot,
    west: worker("west"),
    east: worker("east"),
    south: worker("south"),
    advance: (ms: number) => {
      clock += ms;
    },
  };
}
const conflict = (error: unknown) => error instanceof HostError && error.status === 409;

test("a lost reservation can move before launch and its old owner and lease stay fenced", async (t) => {
  const q = await fixture(t);
  await q.submit();
  const old = await q.west.claim();
  assert.equal((await q.east.poll()).state, "busy");
  await assert.rejects(q.west.leave(), conflict);
  await assert.rejects(q.worker("west", randomUUID()).poll(), conflict);
  await assert.rejects(q.south.act("begin", old), conflict);
  q.advance(workerLeaseMs - 1);
  await q.west.act("renew", old);
  q.advance(workerLeaseMs - 1);
  assert.equal((await q.east.poll()).state, "busy");
  q.advance(1);
  const next = await q.east.claim();
  assert.equal(next.index, old.index);
  assert.notEqual(next.lease, old.lease);
  await assert.rejects(q.west.act("begin", old), conflict);
  await assert.rejects(q.east.act("begin", { ...next, lease: old.lease }), conflict);
  await assert.rejects(q.worker("east", randomUUID()).act("begin", next), conflict);
  await q.east.act("begin", next);
  await assert.rejects(q.east.act("begin", next), conflict);
  const snapshot = await q.snapshot();
  assert.equal(snapshot.jobs[0].shards[0].state, "running");
  assert.ok(!JSON.stringify(snapshot).includes(next.lease));
});

test("a lost launch quarantines shared resources, leaves disjoint work available, and requires a matching acknowledgement", async (t) => {
  const q = await fixture(t);
  await q.submit("run", plan(3));
  const launched = await q.west.claim();
  assert.equal(launched.index, 3);
  await q.west.act("begin", launched);
  q.advance(workerLeaseMs);
  assert.equal((await q.east.poll()).state, "busy");
  assert.equal((await q.west.poll()).state, "quarantined");
  assert.equal((await q.south.claim()).index, 2);
  await assert.rejects(q.west.act("renew", launched), conflict);
  await assert.rejects(q.west.act("abandon", launched), conflict);
  const held = await q.snapshot();
  assert.equal(held.jobs[0].shards[2].state, "blocked");
  assert.equal(held.workers.find((w) => w.id === "west")?.quarantined, true);
  const ack = {
    action: "acknowledge",
    worker: "west",
    jobId: launched.jobId,
    index: launched.index,
  } as const;
  await assert.rejects(q.admin({ ...ack, index: 2 }), conflict);
  await assert.rejects(q.admin({ ...ack, jobId: "different" }), conflict);
  await q.admin(ack);
  await assert.rejects(q.admin(ack), conflict);
  assert.equal((await q.west.poll()).state, "draining");
  assert.equal((await q.east.claim()).index, 1);
  assert.equal((await q.snapshot()).jobs[0].shards[2].state, "blocked");
});

test("draining a busy worker finishes its assignment and an abandoned prelaunch shard returns to the queue", async (t) => {
  const q = await fixture(t);
  await q.submit("run", plan(2, 1));
  const old = await q.west.claim();
  await q.admin({ action: "drain", worker: "west" });
  assert.equal((await q.south.poll()).state, "idle");
  await q.west.act("renew", old);
  await q.west.act("abandon", old);
  assert.equal((await q.west.poll()).state, "draining");
  await q.west.leave();
  const fresh = q.worker("west", randomUUID());
  assert.equal((await fresh.poll()).state, "draining");
  await q.admin({ action: "enable", worker: "west" });
  const next = await fresh.claim();
  assert.equal(next.index, old.index);
  assert.notEqual(next.lease, old.lease);
  await fresh.act("begin", next);
  await fresh.act("abandon", next);
  assert.equal((await q.east.poll()).state, "busy");
  assert.equal((await q.south.claim()).index, 1);
});

for (const end of ["cancel", "expire"] as const) {
  test(
    end + " blocks launched actions, cancels unlaunched work and rejects a late worker",
    async (t) => {
      const q = await fixture(t);
      const p = { ...plan(3), deadline: start + 1000 };
      await q.submit("run", p);
      const executing = await q.west.claim();
      await q.west.act("begin", executing);
      const reserved = await q.south.claim();
      if (end === "cancel") await q.admin({ action: "cancel", jobId: "run" });
      else q.advance(1000);
      const snapshot = await q.snapshot();
      assert.equal(snapshot.jobs[0].status, end === "cancel" ? "cancelled" : "expired");
      assert.deepEqual(
        snapshot.jobs[0].shards.map((s) => s.state),
        ["cancelled", "cancelled", "blocked"],
      );
      assert.equal(snapshot.workers.find((w) => w.id === "west")?.quarantined, true);
      assert.equal(snapshot.workers.find((w) => w.id === "south")?.jobId, undefined);
      await assert.rejects(q.south.act("begin", reserved), conflict);
      await assert.rejects(q.west.act("renew", executing), conflict);
      await assert.rejects(q.admin({ action: "cancel", jobId: "run" }), conflict);
      assert.equal((await q.south.poll()).state, "idle");
    },
  );
}

test("admission is idempotent only for the same run and plan and rejects overlapping windows and stale builds", async (t) => {
  const q = await fixture(t);
  const p = plan();
  const submit = {
    action: "submit",
    jobId: "cycle",
    plan: p,
    digest: fingerprint(p),
    schedule: { name: "release", start },
  } as const;
  const first = await q.admin(submit);
  assert.deepEqual(await q.admin(submit), first);
  await assert.rejects(q.submit("other", p), conflict);
  await assert.rejects(q.submit("cycle", plan(2)), conflict);
  await assert.rejects(
    q.admin({ ...submit, jobId: "later", plan: plan(2), digest: fingerprint(plan(2)) }),
    conflict,
  );
  await assert.rejects(q.admin({ ...submit, digest: sha("tampered") }), /verified/);
  await assert.rejects(q.run("west", { action: "cancel", jobId: "cycle" }), /authorized/);
  await assert.rejects(
    q.run("unknown", { action: "poll", session: randomUUID(), pins }),
    /authorized/,
  );
  const result = await q.run("west", {
    action: "poll",
    session: randomUUID(),
    pins: { ...pins, artifactDigest: sha("old") },
  });
  assert.deepEqual(result, { state: "mismatch" });
  assert.equal((await q.snapshot()).jobs.length, 1);
  const outcomes = await Promise.all([q.south.poll(), q.east.poll()]);
  assert.deepEqual(outcomes.map((o) => o.state).sort(), ["claimed", "idle"]);
});

test("restoring a snapshot revokes sessions, quarantines a launch and never resumes even queued work", async (t) => {
  const q = await fixture(t);
  const root = await mkdtemp(join(tmpdir(), "relay-host-recover-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  await q.submit("run", plan(3));
  const launched = await q.west.claim();
  await q.west.act("begin", launched);
  await q.south.claim();
  const path = join(root, "db.snapshot");
  await q.database.backup(path);
  const db = await openHostStorage({ sqlite: ":memory:" });
  t.after(() => db.close());
  await db.restore(path);
  assert.equal(await db.transaction((tx) => tx.get("restored")), "pending");
  const resumed = q.coordinator(db);
  const snapshot = (await resumed(undefined, { action: "status" })) as HostSnapshot;
  assert.equal(snapshot.jobs[0].status, "blocked");
  assert.deepEqual(
    snapshot.jobs[0].shards.map((s) => s.state),
    ["blocked", "blocked", "blocked"],
  );
  assert.ok(snapshot.workers.every((w) => w.draining && !w.online));
  assert.equal(await db.transaction((tx) => tx.get("restored")), undefined);
  // East was enrolled but had not polled when the snapshot was taken.
  assert.deepEqual(await resumed("east", { action: "poll", session: randomUUID(), pins }), {
    state: "draining",
  });
  assert.deepEqual(await resumed("west", { action: "poll", session: randomUUID(), pins }), {
    state: "quarantined",
  });
  assert.deepEqual(await resumed("south", { action: "poll", session: randomUUID(), pins }), {
    state: "draining",
  });
  assert.equal(
    ((await resumed(undefined, { action: "status" })) as HostSnapshot).jobs[0].status,
    "blocked",
  );
});

test("replicas must agree on exclusive resources, worker IDs and targets even after a launch expires", async (t) => {
  const q = await fixture(t);
  await q.submit("job", plan(3));
  const claim = await q.west.claim();
  await q.west.act("begin", claim);
  q.advance(workerLeaseMs);
  const reordered = q.coordinator(q.database, [...members].reverse());
  const result = await reordered("east", { action: "poll", pins, session: randomUUID() });
  assert.deepEqual(result, { state: "busy" });
  for (const inventory of [
    members.slice(1),
    members.map((w) => ({ ...w, resources: [] })),
    members.map((w) => ({ ...w, targets: ["other"] })),
  ]) {
    const replica = q.coordinator(q.database, inventory);
    await assert.rejects(
      replica("east", { action: "poll", pins, session: randomUUID() }),
      /enrollment/,
    );
  }
  assert.ok((await q.snapshot()).workers.some((w) => w.quarantined));
});

test("recovery fences missed submissions, delayed schedules and pre-restore acknowledgements", async (t) => {
  const q = await fixture(t);
  const root = await mkdtemp(join(tmpdir(), "relay-host-restore-fence-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await q.submit();
  const grant = await q.west.claim();
  await q.west.act("begin", grant);
  await q.west.act("abandon", grant);
  const path = join(root, "snapshot");
  await q.database.backup(path);
  const db = await openHostStorage({ sqlite: ":memory:" });
  t.after(() => db.close());
  await db.restore(path);
  q.advance(10000);
  const run = q.coordinator(db);
  const status = (await run(undefined, { action: "status" })) as HostSnapshot;
  const ack = {
    action: "acknowledge" as const,
    worker: "west",
    jobId: grant.jobId,
    index: grant.index,
  };
  await assert.rejects(run(undefined, ack), conflict);
  const recoveryId = status.workers.find((w) => w.id === "west")?.recoveryId;
  assert.ok(recoveryId);
  await run(undefined, { ...ack, recoveryId });
  const stale = plan(2);
  const make = (p: FleetPlan) => ({
    action: "submit" as const,
    jobId: "missed",
    plan: p,
    digest: fingerprint(p),
  });
  await assert.rejects(run(undefined, make(stale)), /recovery/);
  q.advance(5);
  const fresh = make({ ...stale, createdAt: start + 10005 });
  await assert.rejects(run(undefined, { ...fresh, schedule: { name: "late", start } }), /recovery/);
  await run(undefined, fresh);
  assert.deepEqual(await run("west", { action: "poll", pins, session: randomUUID() }), {
    state: "draining",
  });
});

test("only the initial session can retrieve a lost reservation and polling cannot extend or replay launch", async (t) => {
  const q = await fixture(t);
  await q.submit();
  const claim = await q.west.claim();
  q.advance(workerLeaseMs - 1);
  const reply = await q.west.poll();
  assert.deepEqual(reply, { state: "claimed", replayed: true, claim });
  const session = JSON.parse(
    (await q.database.transaction((tx) => tx.get("worker:west")))!,
  ).session;
  await assert.rejects(
    q.run("west", { action: "poll", session, pins: { ...pins, artifactDigest: sha("changed") } }),
    conflict,
  );
  await assert.rejects(q.worker("west", randomUUID()).poll(), conflict);
  q.advance(1);
  const next = await q.east.claim();
  assert.notEqual(next.lease, claim.lease);
  await q.east.act("begin", next);
  await assert.rejects(q.east.poll(), conflict);
});

test("pending management requests cannot override a newer worker state or a changed hold", async (t) => {
  const q = await fixture(t);
  await q.submit();
  const command = { action: "drain" as const, worker: "west", expectedRevision: 0 };
  await q.admin(command);
  await assert.rejects(q.admin({ ...command, action: "enable" }), conflict);
  const worker = (await q.snapshot()).workers.find((w) => w.id === "west")!;
  await q.admin({ ...command, action: "enable", expectedRevision: worker.controlRevision });
  const claim = await q.west.claim();
  await q.west.act("begin", claim);
  await q.west.act("abandon", claim);
  const ack = {
    action: "acknowledge" as const,
    worker: "west",
    jobId: claim.jobId,
    index: claim.index,
  };
  await assert.rejects(q.admin({ ...ack, expectedUpdatedAt: start + 20 }), conflict);
  await q.admin({ ...ack, expectedUpdatedAt: start });
  await assert.rejects(
    q.admin({ ...command, action: "enable", expectedRevision: worker.controlRevision }),
    conflict,
  );
  assert.ok((await q.snapshot()).workers.find((w) => w.id === "west")?.draining);
});

test("a scheduled run can be repeated manually without taking the next scheduling window", async (t) => {
  const q = await fixture(t);
  q.advance(5000);
  const original = { ...plan(2), createdAt: start + 5000 };
  const digest = fingerprint(original);
  const schedule = { name: "three-hour-suite", start };
  await q.admin({ action: "submit", jobId: "scheduled", plan: original, digest, schedule });
  const rerun = { action: "rerun" as const, jobId: "scheduled", digest, requestId: randomUUID() };
  await assert.rejects(q.admin(rerun), conflict);
  q.advance(600000);
  const before = (await q.snapshot()).jobs[0]!;
  assert.equal(before.status, "expired");
  await assert.rejects(q.admin({ ...rerun, digest: sha("changed") }), conflict);
  await assert.rejects(q.admin({ ...rerun, requestId: "not-a-request-id" }));
  await assert.rejects(q.admin({ ...rerun, requestId: "11111111-1111-4111-1111-111111111111" }));
  await assert.rejects(
    q.admin(Object.assign({ ...rerun }, { plan: { ...original, artifactDigest: sha("other") } })),
  );
  assert.equal((await q.snapshot()).jobs.length, 1);
  const result = await q.admin(rerun);
  const child = "rerun-" + rerun.requestId;
  assert.deepEqual(result, { ok: true, jobId: child });
  const { jobs } = await q.snapshot();
  assert.deepEqual(
    jobs.find((j) => j.id === "scheduled"),
    { ...before, rerunJobId: child },
  );
  const repeated = jobs.find((j) => j.id === child)!;
  assert.equal(repeated.status, "queued");
  assert.equal(repeated.schedule, undefined);
  assert.equal(repeated.rerunOf, "scheduled");
  assert.equal(repeated.createdAt, start + 605000);
  assert.equal(repeated.deadline, start + 1205000);
  assert.equal(repeated.selectionDigest, before.selectionDigest);
  const grant = await q.west.claim();
  assert.equal(grant.jobId, child);
  assert.deepEqual(grant.plan, {
    ...original,
    createdAt: repeated.createdAt,
    deadline: repeated.deadline,
  });
  assert.notEqual(grant.digest, digest);

  // The rerun did not advance the schedule watermark.
  const next = { ...original, createdAt: start + 600000, deadline: start + 1200000 };
  await q.admin({
    action: "submit",
    jobId: "scheduled-2",
    plan: next,
    digest: fingerprint(next),
    schedule: { ...schedule, start: start + 600000 },
  });
  assert.equal((await q.snapshot()).jobs.length, 3);
});

test("a rerun cannot bypass a held desktop, a changed plan or a prior request ID", async (t) => {
  const q = await fixture(t);
  await q.submit();
  const claim = await q.west.claim();
  const rerun = {
    action: "rerun" as const,
    jobId: claim.jobId,
    digest: claim.digest,
    requestId: randomUUID(),
  };
  await q.west.act("begin", claim);
  await q.west.act("abandon", claim);
  await assert.rejects(q.admin(rerun), conflict);
  await q.admin({ action: "acknowledge", jobId: claim.jobId, worker: "west", index: claim.index });
  const key = "plan:" + claim.jobId;
  await q.database.transaction((tx) =>
    tx.put(key, JSON.stringify({ ...claim.plan, projectDigest: sha("changed") })),
  );
  await assert.rejects(q.admin(rerun), /verified shared-format/);
  await q.database.transaction((tx) => tx.put(key, JSON.stringify(claim.plan)));
  await q.admin(rerun);
  const child = (await q.snapshot()).jobs.find((job) => job.rerunOf === claim.jobId)!;
  await q.admin({ action: "cancel", jobId: child.id });
  await assert.rejects(q.admin({ ...rerun, jobId: child.id, digest: child.digest }), conflict);
  await q.admin({ ...rerun, jobId: child.id, digest: child.digest, requestId: randomUUID() });
  assert.equal((await q.snapshot()).jobs.length, 3);
  assert.deepEqual(await q.admin({ ...rerun, requestId: randomUUID() }), {
    ok: true,
    jobId: child.id,
  });
  assert.equal((await q.snapshot()).jobs.length, 3);
});

test("a same-millisecond repeat waits for its new plan timestamp before authorizing a worker", async (t) => {
  const q = await fixture(t);
  await q.submit();
  await q.admin({ action: "cancel", jobId: "run" });
  const request = {
    action: "rerun" as const,
    jobId: "run",
    digest: fingerprint(plan()),
    requestId: randomUUID(),
  };
  await q.admin(request);
  assert.equal((await q.west.poll()).state, "idle");
  q.advance(1);
  const claim = await q.west.claim();
  assert.equal(claim.plan.createdAt, start + 1);
  assert.equal(claim.jobId, "rerun-" + request.requestId);
});

test("restore invalidates every older rerun permission including a source dated ahead of the coordinator", async (t) => {
  const q = await fixture(t);
  const jobId = "before-restore";
  const input = { ...plan(), createdAt: start + 20000 };
  await q.submit(jobId, input);
  await q.admin({ action: "cancel", jobId });
  const action = {
    action: "rerun" as const,
    jobId,
    digest: fingerprint(input),
    requestId: randomUUID(),
  };
  const root = await mkdtemp(join(tmpdir(), "relay-rerun-restore-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "snapshot");
  await q.database.backup(path);
  const restored = await openHostStorage({ sqlite: ":memory:" });
  t.after(() => restored.close());
  await restored.restore(path);
  const run = q.coordinator(restored);
  const snapshot = (await run(undefined, { action: "status" })) as HostSnapshot;
  assert.equal(snapshot.jobs[0]!.rerunBlocked, "restored");
  await assert.rejects(run(undefined, action), conflict);
  // Simulate an older coordinator that restored before epochs were recorded.
  await restored.transaction((tx) => tx.remove("rerunEpoch"));
  await assert.rejects(run(undefined, action), conflict);
  q.advance(5000);
  const p = { ...plan(2), createdAt: start + 5000 };
  const digest = fingerprint(p);
  await run(undefined, { action: "submit", jobId: "new", plan: p, digest });
  await run(undefined, { action: "cancel", jobId: "new" });
  await run(undefined, { ...action, jobId: "new", digest });
  assert.equal(((await run(undefined, { action: "status" })) as HostSnapshot).jobs.length, 3);
});

test("a failed finish rolls back evidence, worker release and the execution marker together", async (t) => {
  const q = await fixture(t);
  await q.submit();
  const session = randomUUID();
  const worker = q.worker("west", session);
  const claim = await worker.claim();
  await worker.act("begin", claim);
  const { jobId, index, lease, digest, slot } = claim;
  const action = { action: "finish" as const, jobId, index, lease, session };
  const time = new Date(start).toISOString();
  const report = Buffer.from(
    JSON.stringify({
      schemaVersion: "report-1",
      run: {
        id: "verified-execution",
        runner: { name: "e2e", version: runnerVersion },
        startedAt: time,
        finishedAt: time,
        targets: [{ id: pins.target }],
        shard: { index, total: 1 },
        status: "passed",
        exitCode: 0,
        errors: [],
        results: [
          {
            id: "case-0",
            kind: "test",
            titlePath: ["case"],
            file: "case.e2e.ts",
            targetId: pins.target,
            selected: true,
            status: "passed",
            attempts: [
              {
                status: "passed",
                cleanup: "complete",
                durationMs: 0,
                secondaryErrors: [],
                steps: [],
              },
            ],
          },
        ],
      },
    }),
  );
  const payload = {
    report,
    receipt: {
      slot,
      artifactDirectory: ".relay/fleet-123456",
      startedAt: start,
      finishedAt: start,
      planDigest: digest,
      exitCode: 0,
      sha256: sha(report),
    },
  };
  const failedCommit = q.coordinator({
    ...q.database,
    transaction: (fn) =>
      q.database.transaction(async (tx) => {
        await fn(tx);
        assert.ok(await tx.get("report:run:1"));
        assert.equal(await tx.get("live:run"), undefined);
        throw new Error("simulated commit failure");
      }),
  });
  const before = await q.snapshot();
  await assert.rejects(failedCommit("west", action, payload), /simulated commit failure/);
  assert.deepEqual(await q.snapshot(), before);
  await q.database.transaction(async (tx) => {
    assert.deepEqual(await tx.keys("report:"), []);
    assert.deepEqual(await tx.keys("execution:"), []);
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.deepEqual(await q.run("west", action, payload), { state: "passed" });
  }
  const result = await q.admin({ action: "evidence", jobId, index });
  assert.deepEqual(result, { receipt: payload.receipt, report: report.toString("base64") });
});
