import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { initHost, readHostConfig, readCredentials, validateCredentials } from "./host-config.js";
import { hostClient, startCoordinator, startHostViewer } from "./host-http.js";
import { HostError, type HostSnapshot, type HostClaim } from "./host-model.js";
import { reconfigureHost } from "./host-queue.js";
import { openHostStorage } from "./host-storage.js";
import { exportHost } from "./host-client.js";
import { sha, fingerprint, planShards, runnerVersion, type FleetPlan } from "./fleet-plan.js";
import { enroll } from "./host-agent.js";
import { inspectionSchema, inviteSchema } from "@relay/protocol/fleet";
import { readTimings } from "./host-timing.js";

const pins = { target: "macOS", projectDigest: sha("suite"), artifactDigest: sha("app") };
const denied = (e: unknown) => e instanceof HostError && e.status === 403;
const refused = (e: unknown) => e instanceof HostError && e.status === 409;

async function server(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "relay-coordinator-test-"));
  const dir = join(root, "private");
  const options = { dir, port: 8790, workers: 2, targets: [pins.target] };
  await initHost(options);
  await assert.rejects(initHost(options), /EEXIST/);
  const config = await readHostConfig(join(dir, "server.json"));
  const db = await openHostStorage(config.storage);
  const service = await startCoordinator({ ...config, port: 0 }, db);
  t.after(async () => {
    await service.close();
    await db.close();
    await rm(root, { force: true, recursive: true });
  });
  const url = "http://127.0.0.1:" + service.port;
  const operator = hostClient({ url, token: config.operator });
  const viewer = hostClient({ url, token: config.viewer });
  const worker = hostClient({ url, token: config.workers[0]!.token });
  const second = hostClient({ url, token: config.workers[1]!.token });
  const jobId = "build-a";
  const createdAt = Date.now() - 5000;
  const plan: FleetPlan = {
    version: 1,
    ...pins,
    createdAt,
    deadline: createdAt + 300000,
    runner: runnerVersion,
    machines: 2,
    inventoryDigest: sha("inventory"),
    shards: [
      { index: 1, ids: ["first"], estimateMs: 10 },
      { index: 2, ids: ["second"], estimateMs: 5 },
    ],
  };
  const submit = { action: "submit" as const, jobId, plan, digest: fingerprint(plan) };
  return { root, dir, url, config, db, operator, viewer, worker, second, submit, jobId };
}

function completed(claim: HostClaim, session: string, execution = randomUUID()) {
  const { jobId, index, lease, slot, plan } = claim;
  const id = plan.shards[index - 1]!.ids[0]!;
  const doc = {
    schemaVersion: "report-1",
    run: {
      id: execution,
      runner: { name: "e2e", version: runnerVersion },
      startedAt: new Date(plan.createdAt).toISOString(),
      finishedAt: new Date(plan.createdAt + 500).toISOString(),
      targets: [{ id: plan.target }],
      shard: { index, total: plan.shards.length },
      status: "passed",
      exitCode: 0,
      errors: [],
      results: [
        {
          id,
          selected: true,
          targetId: plan.target,
          kind: "test",
          titlePath: ["case"],
          file: "example.e2e.ts",
          status: "passed",
          attempts: [
            {
              index: 0,
              status: "passed",
              durationMs: 1,
              cleanup: "complete",
              secondaryErrors: [],
              steps: [{ status: "passed", api: "expect.toBeVisible" }],
            },
          ],
        },
      ],
    },
  };
  const receipt = {
    slot,
    artifactDirectory: ".relay/fleet-123456",
    startedAt: plan.createdAt,
    finishedAt: plan.createdAt + 500,
    planDigest: claim.digest,
    exitCode: 0,
    sha256: fingerprint(doc),
  };
  return {
    action: "finish" as const,
    session,
    jobId,
    index,
    lease,
    receipt,
    report: Buffer.from(JSON.stringify(doc)).toString("base64"),
  };
}

test("private config, role separation and the local viewer keep credentials, plans and raw evidence out of the browser", async (t) => {
  const { dir, url, config, worker, operator, viewer, submit, jobId } = await server(t);
  assert.equal((await stat(dir)).mode & 0o777, 0o700);
  assert.equal((await stat(join(dir, "mac-1.json"))).mode & 0o777, 0o600);
  assert.equal((await readCredentials(join(dir, "mac-1.json"))).token, config.workers[0]?.token);
  assert.throws(
    () => validateCredentials({ url: "http://server.local", token: config.viewer }),
    /HTTPS/,
  );
  assert.equal((await fetch(url + "/health")).status, 200);
  const deniedOrigin = await fetch(url + "/v1/status", {
    method: "POST",
    headers: { authorization: "Bearer " + config.viewer, origin: url },
  });
  assert.equal(deniedOrigin.status, 403);
  await assert.rejects(viewer(submit), denied);
  await assert.rejects(worker({ action: "status" }), denied);
  await assert.rejects(operator({ action: "poll", pins, session: randomUUID() }), denied);
  await operator(submit);
  await assert.rejects(viewer({ action: "manifest", jobId }), denied);
  await assert.rejects(viewer({ action: "cancel", jobId }), denied);
  const local = await startHostViewer(viewer);
  try {
    const page = await (await fetch(local.url)).text();
    const snapshot = await (await fetch(local.url + "snapshot")).text();
    assert.equal(JSON.parse(snapshot).jobs[0].id, jobId);
    for (const field of [
      config.operator,
      config.viewer,
      config.workers[0]!.token,
      pins.projectDigest,
      "first case secret",
    ]) {
      assert.equal((page + snapshot).includes(field), false);
    }
    assert.equal(
      (await fetch(local.url + "snapshot", { headers: { origin: "https://wrong.invalid" } }))
        .status,
      403,
    );
    assert.equal((await fetch(local.url + "other")).status, 404);
  } finally {
    local.server.close();
    local.server.closeAllConnections();
  }
});

test("concurrent HTTP claims, exact acknowledgements and independently verified release exports", async (t) => {
  const { root, operator, worker, second, submit, jobId, viewer } = await server(t);
  await operator(submit);
  const session = randomUUID(),
    other = randomUUID();
  const [a, b] = await Promise.all([
    worker<{ claim: HostClaim }>({ action: "poll", pins, session }),
    second<{ claim: HostClaim }>({ action: "poll", pins, session: other }),
  ]);
  assert.notEqual(a.claim.index, b.claim.index);
  const one = completed(a.claim, session),
    two = completed(b.claim, other);
  await assert.rejects(worker(one), refused);
  await assert.rejects(second({ ...one, action: "begin" }), refused);
  const launch = { action: "begin" as const, session, jobId, index: one.index, lease: one.lease };
  await worker(launch);
  await assert.rejects(worker(launch), refused);
  await assert.rejects(
    worker({ ...one, receipt: { ...one.receipt, sha256: sha("changed") } }),
    /Evidence/,
  );
  const active = await viewer<HostSnapshot>({ action: "status", jobId });
  assert.ok(active.jobs[0]!.shards.every((s) => !("passedTests" in s)));
  assert.deepEqual(await worker(one), { state: "passed" });
  assert.deepEqual(await worker(one), { state: "passed" });
  const partialCounts = (await viewer<HostSnapshot>({ action: "status", jobId })).jobs[0]!.shards;
  assert.equal(partialCounts[one.index - 1]?.passedTests, 1);
  assert.equal(partialCounts[two.index - 1]?.passedTests, undefined);
  await assert.rejects(worker({ ...one, receipt: { ...one.receipt, exitCode: 1 } }), refused);
  const partial = await exportHost(operator, jobId, join(root, "partial"));
  assert.equal(partial.status, "incomplete");
  await second({ action: "begin", session: other, jobId, index: two.index, lease: two.lease });
  await second(two);
  const snapshot = await viewer<HostSnapshot>({ action: "status", jobId });
  assert.equal(snapshot.jobs[0]?.status, "passed");
  assert.deepEqual(
    snapshot.jobs[0]!.shards.map((s) => s.passedTests),
    [1, 1],
  );
  assert.ok(!JSON.stringify(snapshot).includes(one.lease));
  const out = join(root, "report");
  const gate = await exportHost(operator, jobId, out);
  assert.equal(gate.status, "passed");
  assert.equal(gate.completedCases, 2);
  for (const name of ["summary.json", "findings.json", "junit.xml", "index.html", "host.json"])
    assert.ok((await readFile(join(out, name))).length > 0);
  await assert.rejects(exportHost(operator, jobId, out), /EEXIST/);
});

test("reusing an upstream execution ID blocks both records and never produces a passing export", async (t) => {
  const { root, operator, worker, submit, jobId } = await server(t);
  await operator(submit);
  const session = randomUUID(),
    execution = randomUUID();
  for (const state of ["passed", "blocked"]) {
    const { claim } = await worker<{ claim: HostClaim }>({ action: "poll", session, pins });
    await worker({ action: "begin", session, jobId, index: claim.index, lease: claim.lease });
    assert.deepEqual(await worker(completed(claim, session, execution)), { state });
  }
  const snapshot = await operator<HostSnapshot>({ action: "status" });
  assert.deepEqual(
    snapshot.jobs[0]!.shards.map((s) => s.state),
    ["blocked", "blocked"],
  );
  assert.ok(snapshot.jobs[0]!.shards.every((s) => !("passedTests" in s)));
  assert.equal(snapshot.workers[0]?.quarantined, true);
  assert.equal((await exportHost(operator, jobId, join(root, "incomplete"))).status, "incomplete");
});

for (const cause of ["assertion", "deadline", "runner"] as const) {
  test(`verified case totals match the details of a mixed batch after ${cause} failure`, async (t) => {
    const { operator, viewer, worker, submit, jobId, db } = await server(t);
    const ids = ["first", "second", "third"];
    const plan = { ...submit.plan, shards: [{ index: 1, ids, estimateMs: 10 }] };
    const digest = fingerprint(plan);
    await operator({ ...submit, plan, digest });
    const session = randomUUID();
    const { claim } = await worker<{ claim: HostClaim }>({ action: "poll", session, pins });
    await worker({ action: "begin", jobId, session, index: claim.index, lease: claim.lease });
    const done = completed(claim, session);
    const doc = JSON.parse(Buffer.from(done.report, "base64").toString());
    const run = doc.run;
    run.results = ids.map((id) => ({ ...structuredClone(run.results[0]), id }));
    run.exitCode = done.receipt.exitCode = 1;
    run.status = run.results[1].status = run.results[1].attempts[0].status = "failed";
    run.results[1].attempts[0].error = {
      code: "ASSERTION_FAILED",
      message: "confidential actual value",
    };
    if (cause === "deadline") done.receipt.finishedAt = plan.deadline + 1;
    if (cause === "runner")
      run.errors.push({ code: "RUN_FAILED", message: "private runner error" });
    done.receipt.sha256 = fingerprint(doc);
    done.report = Buffer.from(JSON.stringify(doc)).toString("base64");
    const forged = { ...done, passedTests: 3 };
    assert.deepEqual(await worker(forged), { state: "failed" });
    const snapshot = await viewer<HostSnapshot>({ action: "status", jobId });
    const batch = snapshot.jobs[0]!.shards[0]!;
    assert.equal(batch.tests, 3);
    const detail = await viewer<{ tests: { status: string }[] }>({
      action: "cases",
      jobId,
      digest,
      index: 1,
    });
    const retry = {
      action: "rerun" as const,
      scope: "failed" as const,
      jobId,
      digest,
      requestId: randomUUID(),
    };
    await assert.rejects(viewer(retry), denied);
    await assert.rejects(worker(retry), denied);
    if (cause === "assertion") {
      assert.equal(snapshot.jobs[0]!.failedRerunTests, 1);
      const key = "report:" + jobId + ":1";
      await db.transaction(async (tx) => tx.put(key, Buffer.from("{}").toString("base64")));
      await assert.rejects(operator(retry), refused);
      await db.transaction(async (tx) => tx.put(key, done.report));
      await assert.rejects(operator({ ...retry, digest: sha("stale") }), refused);
      await assert.rejects(operator(Object.assign({}, retry, { ids: ["first"] })));
      const next = await operator<{ jobId: string }>(retry);
      assert.deepEqual(await operator({ ...retry, requestId: randomUUID() }), next);
      await assert.rejects(
        operator({ action: "rerun", jobId, digest, requestId: randomUUID() }),
        refused,
      );
      const successor = await operator<{ job: HostSnapshot["jobs"][number]; plan: FleetPlan }>({
        action: "manifest",
        jobId: next.jobId,
      });
      assert.equal(successor.job.failureSubset, true);
      assert.equal(successor.job.tests, 1);
      assert.equal(successor.job.rerunOf, jobId);
      assert.equal(successor.plan.failureSource, digest);
      assert.equal(successor.plan.artifactDigest, plan.artifactDigest);
      assert.equal(successor.plan.inventoryDigest, plan.inventoryDigest);
      assert.deepEqual(
        successor.plan.shards.map((s) => s.ids),
        [["second"]],
      );
      assert.equal(batch.passedTests, 2);
      assert.deepEqual(
        detail.tests.map((t) => t.status),
        ["passed", "review", "passed"],
      );
    } else {
      assert.equal(snapshot.jobs[0]!.failedRerunTests, undefined);
      await assert.rejects(operator(retry), refused);
      assert.ok(!("passedTests" in batch));
      assert.ok(detail.tests.every((t) => t.status === "blocked"));
    }
  });
}

for (const clean of [true, false]) {
  test(
    clean
      ? "an ordinary failure opens a review without quarantining a clean worker"
      : "a broken teardown holds the worker and preserves its verified failure",
    async (t) => {
      const { viewer, operator, worker, second, submit, jobId, root } = await server(t);
      const plan = { ...submit.plan, shards: submit.plan.shards.slice(0, 1) };
      await operator({ ...submit, plan, digest: fingerprint(plan) });
      const session = randomUUID();
      const { claim } = await worker<{ claim: HostClaim }>({ action: "poll", session, pins });
      const done = completed(claim, session);
      await worker({ action: "begin", jobId, session, index: claim.index, lease: claim.lease });
      const doc = JSON.parse(Buffer.from(done.report, "base64").toString());
      const row = doc.run.results[0];
      doc.run.exitCode = done.receipt.exitCode = 1;
      doc.run.status = row.status = row.attempts[0].status = "failed";
      row.attempts[0].error = { code: "ASSERTION_FAILED", message: "confidential actual value" };
      if (!clean) row.attempts[0].cleanup = "failed";
      done.receipt.sha256 = fingerprint(doc);
      done.report = Buffer.from(JSON.stringify(doc)).toString("base64");
      assert.deepEqual(await worker(done), { state: "failed" });
      assert.deepEqual(await worker({ action: "poll", session, pins }), {
        state: clean ? "idle" : "quarantined",
      });
      const view = await viewer<HostSnapshot>({ action: "status" });
      assert.equal(view.jobs[0]?.shards[0]?.passedTests, 0);
      assert.equal(view.incidents?.length, 1);
      const incident = view.incidents![0]!;
      assert.equal(incident.state, "open");
      const cases = { action: "cases" as const, digest: claim.digest, jobId, index: claim.index };
      const publicResults = await viewer(cases);
      assert.deepEqual(publicResults, await operator(cases));
      assert.deepEqual(publicResults, {
        tests: [
          {
            caseHash: fingerprint(row.id),
            status: "review",
            durationMs: 1,
            attempts: 1,
            steps: 1,
          },
        ],
      });
      await assert.rejects(viewer({ ...cases, digest: sha("wrong plan") }), refused);
      await assert.rejects(worker(cases), denied);
      await assert.rejects(viewer({ action: "evidence", jobId, index: claim.index }), denied);
      const review = {
        action: "review" as const,
        id: incident.id,
        jobId,
        owner: "quality",
        decision: "assign" as const,
      };
      await assert.rejects(viewer(review), denied);
      await assert.rejects(operator({ ...review, decision: "resolve" }), refused);
      assert.equal((await operator<{ owner: string }>(review)).owner, "quality");
      await assert.rejects(viewer({ action: "events", jobId }), denied);
      const log = await operator<{ events: { action: string }[] }>({ action: "events", jobId });
      assert.deepEqual(
        log.events.map((e) => e.action),
        ["assign", clean ? "failed" : "held", "launched", "reserved", "submitted"],
      );
      for (const secret of [
        session,
        claim.lease,
        "confidential actual value",
        pins.projectDigest,
        done.receipt.sha256,
      ])
        assert.equal(JSON.stringify([view, log, publicResults]).includes(secret), false);
      const rerun = {
        action: "rerun" as const,
        jobId,
        digest: claim.digest,
        requestId: randomUUID(),
      };
      await assert.rejects(viewer(rerun), denied);
      await assert.rejects(worker(rerun), denied);
      if (!clean) await assert.rejects(operator(rerun), refused);
      if (!clean) {
        await assert.rejects(operator({ action: "enable", worker: "mac-1" }), refused);
        await operator({ action: "acknowledge", jobId, index: claim.index, worker: "mac-1" });
        assert.ok(
          (await viewer<HostSnapshot>({ action: "status" })).workers.find((w) => w.id === "mac-1")
            ?.draining,
        );
      }
      const next = await operator<{ ok: true; jobId: string }>(rerun);
      assert.equal(next.ok, true);
      assert.deepEqual(await operator(rerun), next);
      const retrySession = randomUUID();
      const { claim: successor } = await second<{ claim: HostClaim }>({
        action: "poll",
        session: retrySession,
        pins,
      });
      assert.equal(successor.jobId, next.jobId);
      await second({
        action: "begin",
        jobId: next.jobId,
        session: retrySession,
        index: successor.index,
        lease: successor.lease,
      });
      await second(completed(successor, retrySession));
      const passed = await viewer<HostSnapshot>({ action: "status" });
      assert.equal(passed.jobs.find((j) => j.id === jobId)?.status, "failed");
      assert.equal(passed.jobs.find((j) => j.id === next.jobId)?.status, "passed");
      assert.equal(passed.incidents?.[0]?.state, "passing");
      assert.equal(passed.incidents?.[0]?.lastJob, next.jobId);
      // A clean rerun can suggest a flaky assertion, never a flaky cleanup.
      assert.equal(passed.incidents?.[0]?.possibleFlake, clean);
      const actions = (
        await operator<{ events: { action: string }[] }>({ action: "events", jobId })
      ).events;
      assert.equal(actions.filter((e) => e.action === "rerun").length, 1);
      assert.equal((await exportHost(operator, jobId, join(root, "failed"))).status, "failed");
    },
  );
}

test("rotating credentials requires a quiet fleet and immediately retires the old coordinator", async (t) => {
  const { worker, config, db, viewer, operator, submit, jobId, url } = await server(t);
  const changed = { ...config, port: 0, viewer: sha(randomUUID()) };
  const session = randomUUID();
  await worker({ action: "poll", session, pins });
  await assert.rejects(reconfigureHost(db, changed), refused);
  await worker({ action: "leave", session });
  await operator(submit);
  await assert.rejects(reconfigureHost(db, changed), refused);
  await operator({ action: "cancel", jobId });
  await reconfigureHost(db, changed);
  await assert.rejects(viewer({ action: "status" }), refused);
  assert.equal((await fetch(url + "/health")).status, 503);
  await assert.rejects(startCoordinator({ ...config, port: 0 }, db), refused);
  const current = await startCoordinator(changed, db);
  try {
    const target = "http://127.0.0.1:" + current.port;
    const fresh = hostClient({ url: target, token: changed.viewer });
    const stale = hostClient({ url: target, token: config.viewer });
    await assert.rejects(stale({ action: "status" }), { status: 401 });
    assert.ok((await fresh<HostSnapshot>({ action: "status" })).workers.every((w) => w.draining));
  } finally {
    await current.close();
  }
});

test("workers on the wrong build are distinguishable from ready capacity without publishing their pins", async (t) => {
  const { worker, viewer, operator, submit } = await server(t);
  const session = randomUUID();
  await operator(submit);
  const old = { ...pins, artifactDigest: sha("old") };
  assert.deepEqual(await worker({ action: "poll", session, pins: old }), { state: "mismatch" });
  const snapshot = await viewer<HostSnapshot>({ action: "status" });
  assert.equal(snapshot.workers.find((w) => w.id === "mac-1")?.mismatch, true);
  assert.ok(!JSON.stringify(snapshot).includes(old.artifactDigest));
  await worker({ action: "poll", session, pins });
  const ready = await viewer<HostSnapshot>({ action: "status" });
  assert.ok(!ready.workers.find((w) => w.id === "mac-1")?.mismatch);
});

test("scheduled timing reorders the next immutable plan only from verified, still-valid work", async (t) => {
  const { worker, operator, viewer, submit, jobId } = await server(t);
  const session = randomUUID();
  const execution = randomUUID();
  const start = submit.plan.createdAt;
  const name = "nightly";
  const input = { name, target: pins.target, projectDigest: pins.projectDigest };
  await operator({ ...submit, schedule: { name, start } });
  await assert.rejects(readTimings(viewer, input), denied);
  await assert.rejects(readTimings(worker, input), denied);
  for (const index of [1, 2]) {
    assert.equal((await readTimings(operator, input)).byHash.size, 0);
    const { claim } = await worker<{ claim: HostClaim }>({ action: "poll", pins, session });
    assert.equal(claim.index, index);
    const snapshot = await viewer<HostSnapshot>({ action: "status" });
    assert.ok(snapshot.jobs[0]!.shards[index - 1]!.startedAt);
    assert.equal(snapshot.jobs[0]!.shards[index - 1]!.estimateMs, index === 1 ? 10 : 5);
    assert.equal(snapshot.jobs[0]!.machines, 2);
    await worker({ action: "begin", index, jobId, lease: claim.lease, session });
    const done = completed(claim, session, index === 1 ? execution : randomUUID());
    const report = JSON.parse(Buffer.from(done.report, "base64").toString());
    report.run.results[0].attempts[0].durationMs = index === 1 ? 100 : 490;
    done.report = Buffer.from(JSON.stringify(report)).toString("base64");
    done.receipt.sha256 = fingerprint(report);
    await worker(done);
    await worker(done);
  }
  const profile = await readTimings(operator, input);
  assert.equal(profile.byHash.size, 2);
  assert.equal(profile.byHash.get(fingerprint("first")), 100);
  assert.equal(profile.byHash.get(fingerprint("second")), 490);
  assert.ok(profile.overheadMs >= 400);
  for (const other of [{ projectDigest: sha("different") }, { name: "other" }, { target: "other" }])
    assert.equal((await readTimings(operator, { ...input, ...other })).byHash.size, 0);
  const cases = ["first", "second"].map((id) => ({
    id,
    kind: "test" as const,
    disposition: "run" as const,
    agent: "default",
    serialId: undefined,
    target: pins.target,
  }));
  const selection = await planShards(async (index) => (index ? [cases[index - 1]!] : cases), {
    target: pins.target,
    machines: 2,
    batch: 1,
    estimateMs: 60000,
    profile,
  });
  const plan = { ...submit.plan, ...selection, createdAt: start + 1 };
  await operator({ ...submit, plan, digest: fingerprint(plan), jobId: "next" });
  const { claim } = await worker<{ claim: HostClaim }>({ action: "poll", pins, session });
  assert.equal(claim.index, 2);
  assert.equal(claim.plan.shards[1]?.estimateMs, 490 + profile.overheadMs);
  await worker({ action: "begin", jobId: "next", index: claim.index, lease: claim.lease, session });
  await worker(completed(claim, session, execution));
  assert.equal(
    (await readTimings(operator, input)).byHash.size,
    0,
    "A duplicate execution invalidates the source",
  );
});

test("one-use enrollment rotates a paused slot and waits for the Mac to confirm an approved release", async (t) => {
  const { operator, worker, viewer, config, url, root } = await server(t);
  const id = config.workers[0]!.id;
  const read = async () =>
    (await operator<HostSnapshot>({ action: "status" })).workers.find((w) => w.id === id)!;
  const change = async () => ({ worker: id, revision: (await read()).controlRevision ?? 0 });
  const create = async () =>
    inviteSchema.parse(await operator({ action: "invite", ...(await change()) }));
  const poll = { action: "poll" as const, pins, session: randomUUID() };
  const unauthorized = (e: unknown) => e instanceof HostError && e.status === 401;
  await assert.rejects(create(), refused);
  await operator({ action: "drain", worker: id });
  await assert.rejects(viewer({ action: "invite", ...(await change()) }), denied);
  const stale = await create();
  const ticket = await create();
  const saved = join(root, "worker.json");
  assert.ok(!JSON.stringify(await read()).includes(ticket.code));
  await assert.rejects(enroll(url, id, stale.code, join(root, "stale.json")), unauthorized);
  await assert.rejects(
    enroll(url, config.workers[1]!.id, ticket.code, join(root, "different.json")),
    unauthorized,
  );
  await enroll(url, id, ticket.code, saved);
  await assert.rejects(enroll(url, id, ticket.code, join(root, "replay.json")), unauthorized);
  await assert.rejects(worker(poll), unauthorized);
  await assert.rejects(operator({ action: "enable", worker: id }), refused);
  assert.equal((await stat(saved)).mode & 0o777, 0o600);
  const fresh = hostClient(await readCredentials(saved));
  assert.equal((await read()).agent?.paired, true);
  const beat = {
    action: "agent" as const,
    session: randomUUID(),
    profiles: ["v1", "v2"],
    current: "v1",
  };
  await assert.rejects(fresh({ ...beat, current: "" }));
  const result = await fresh<{ desired: string; paused: boolean }>(beat);
  assert.equal(result.paused, true);
  assert.equal(result.desired, "v1");
  await assert.rejects(fresh({ ...beat, session: randomUUID() }), refused);
  const configure = { action: "configure" as const, ...(await change()), profile: "v2" };
  await assert.rejects(operator({ ...configure, profile: "bad" }), refused);
  await operator(configure);
  await assert.rejects(operator(configure), refused);
  assert.equal((await fresh<{ desired: string }>(beat)).desired, "v2");
  await assert.rejects(operator({ action: "enable", worker: id }), refused);
  await fresh({ ...beat, current: "v2", issue: "preflight" });
  await assert.rejects(operator({ action: "enable", worker: id }), refused);
  await fresh({ ...beat, current: "v2" });
  await operator({ action: "enable", worker: id });
  assert.deepEqual(await fresh(poll), { state: "idle" });
  await operator({ action: "drain", worker: id });
  await assert.rejects(create(), refused);
  await assert.rejects(operator({ ...configure, ...(await change()) }), refused);
});

test("inspection binds a verified batch to a single case, drops raw details and compares earlier outcomes", async (t) => {
  const { operator, viewer, worker, submit } = await server(t);
  const session = randomUUID();
  for (const [offset, jobId] of ["previous", "current"].entries()) {
    const plan = { ...submit.plan, createdAt: submit.plan.createdAt + offset };
    const digest = fingerprint(plan);
    await operator({ ...submit, jobId, plan, digest });
    for (let n = 0; n < 2; n++) {
      const { claim } = await worker<{ claim: HostClaim }>({ action: "poll", session, pins });
      const done = completed(claim, session);
      await worker({ action: "begin", jobId, index: claim.index, lease: claim.lease, session });
      await worker(done);
    }
    const focus = { index: 1, jobId, digest, caseHash: fingerprint("first") };
    const inspect = { action: "inspect" as const, focus };
    await assert.rejects(viewer(inspect), denied);
    await assert.rejects(operator({ ...inspect, focus: { ...focus, index: 2 } }));
    await assert.rejects(
      operator({ ...inspect, focus: { ...focus, digest: sha("different") } }),
      refused,
    );
    const result = inspectionSchema.parse(await operator(inspect));
    assert.equal(result.attempts[0]?.steps[0]?.operation, "Check");
    assert.equal(result.history.length, offset);
    assert.doesNotMatch(JSON.stringify(result), /example\.e2e|toBeVisible|titlePath/);
    if (offset) {
      assert.equal(result.history[0]?.jobId, "previous");
      assert.equal(result.history[0]?.sameBuild, true);
      assert.equal(result.history[0]?.passed, true);
    }
  }
});
