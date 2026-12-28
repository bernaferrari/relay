import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fingerprint, runnerVersion, sha, type FleetPlan } from "./fleet-plan.js";
import { exportHost } from "./host-client.js";
import type { HostRequest } from "./host-http.js";
import { HostError, type HostClaim, type HostSnapshot } from "./host-model.js";
import { hostCoordinator } from "./host-queue.js";
import { openHostStorage } from "./host-storage.js";

const files = [
  "findings.json",
  "host.json",
  "index.html",
  "junit.xml",
  "plan.json",
  "shard-1",
  "summary.json",
];

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "relay-host-export-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const db = await openHostStorage({ sqlite: ":memory:" });
  t.after(() => db.close());
  const pins = { target: "macOS", projectDigest: sha("test"), artifactDigest: sha("app") };
  const dispatch = hostCoordinator(db, [{ id: "west", targets: [pins.target] }]);
  const session = randomUUID();
  const execution = randomUUID();
  const jobId = "first";
  async function finish(id: string) {
    const createdAt = Date.now() - 1000;
    const plan: FleetPlan = {
      version: 1,
      runner: runnerVersion,
      ...pins,
      inventoryDigest: sha(id),
      machines: 1,
      createdAt,
      deadline: createdAt + 60000,
      shards: [{ index: 1, ids: ["case"], estimateMs: 100 }],
    };
    const digest = fingerprint(plan);
    await dispatch(undefined, { action: "submit", jobId: id, plan, digest });
    const { claim } = (await dispatch("west", { action: "poll", session, pins })) as {
      claim: HostClaim;
    };
    const { index, lease, slot } = claim;
    const ticket = { session, jobId: id, index, lease };
    await dispatch("west", { action: "begin", ...ticket });
    const startedAt = Date.now();
    const time = new Date(startedAt).toISOString();
    const report = Buffer.from(
      JSON.stringify({
        schemaVersion: "report-1",
        run: {
          id: execution,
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
              id: "case",
              selected: true,
              targetId: pins.target,
              kind: "test",
              titlePath: ["case"],
              file: "case.e2e.ts",
              status: "passed",
              attempts: [
                {
                  index: 0,
                  status: "passed",
                  durationMs: 0,
                  cleanup: "complete",
                  secondaryErrors: [],
                  steps: [{ status: "passed", api: "expect.toBeVisible" }],
                },
              ],
            },
          ],
        },
      }),
    );
    const receipt = {
      slot,
      artifactDirectory: ".relay/fleet-123456",
      startedAt,
      finishedAt: startedAt,
      planDigest: digest,
      exitCode: 0,
      sha256: sha(report),
    };
    return dispatch("west", { action: "finish", ...ticket }, { receipt, report });
  }
  async function call<T>(request: HostRequest) {
    return (await dispatch(undefined, request)) as T;
  }
  assert.deepEqual(await finish(jobId), { state: "passed" });
  return { root, out: join(root, "results"), call, jobId, invalidate: () => finish("duplicate") };
}

test("a second run invalidating evidence during rendering prevents all release artifacts", async (t) => {
  const { root, out, jobId, call, invalidate } = await fixture(t);
  let checks = 0;
  async function interleaved<T>(request: HostRequest) {
    if (request.action === "status" && ++checks === 2) {
      const entries = await readdir(root);
      assert.equal(entries.length, 1);
      const stage = join(root, entries[0]);
      assert.notEqual(stage, out);
      assert.equal((await stat(stage)).mode & 0o777, 0o700);
      assert.deepEqual((await readdir(stage)).sort(), files);
      assert.deepEqual(await invalidate(), { state: "blocked" });
    }
    return call<T>(request);
  }
  await assert.rejects(
    exportHost(interleaved, jobId, out),
    (error: unknown) => error instanceof HostError && error.status === 409,
  );
  assert.equal(checks, 2);
  assert.equal((await call<HostSnapshot>({ action: "status", jobId })).jobs[0].status, "blocked");
  assert.deepEqual(await readdir(root), []);
});

test("loss of coordinator confirmation after rendering leaves no published or temporary report", async (t) => {
  const { root, out, jobId, call } = await fixture(t);
  let checks = 0;
  async function unavailable<T>(request: HostRequest) {
    if (request.action === "status" && ++checks === 2) throw Error("connection lost");
    return call<T>(request);
  }
  await assert.rejects(exportHost(unavailable, jobId, out), /connection lost/);
  assert.deepEqual(await readdir(root), []);
});

test("two concurrent exports publish one complete private report with permanent paths", async (t) => {
  const { root, out, jobId, call } = await fixture(t);
  const results = await Promise.allSettled([
    exportHost(call, jobId, out),
    exportHost(call, jobId, out),
  ]);
  const winner = results.find((r) => r.status === "fulfilled");
  assert.ok(winner);
  assert.equal(winner.value.status, "passed");
  assert.equal(results.find((r) => r.status === "rejected")?.reason.code, "EEXIST");
  assert.deepEqual(await readdir(root), ["results"]);
  assert.deepEqual((await readdir(out)).sort(), files);
  assert.equal((await stat(out)).mode & 0o777, 0o700);
  const path = join(out, "summary.json");
  assert.equal(winner.value.summaryFile, path);
  const summary = JSON.parse(await readFile(path, "utf8"));
  assert.equal(summary.summaryFile, path);
  assert.equal(summary.results[0].report, "shard-1/report.json");
  assert.ok((await stat(join(out, summary.results[0].report))).isFile());
  for (const name of files) {
    if (name !== "shard-1")
      assert.ok(!(await readFile(join(out, name), "utf8")).includes(".relay-export-"));
  }
});

test("an existing path cannot be replaced even when empty or a symlink", async (t) => {
  const { root, out, jobId, call } = await fixture(t);
  await mkdir(out);
  const original = await stat(out);
  await assert.rejects(exportHost(call, jobId, out), { code: "EEXIST" });
  assert.equal((await stat(out)).ino, original.ino);
  assert.deepEqual(await readdir(out), []);
  await writeFile(join(out, "prior"), "keep");
  const alias = join(root, "alias");
  await symlink(out, alias);
  await assert.rejects(exportHost(call, jobId, alias), { code: "EEXIST" });
  assert.deepEqual(await readdir(out), ["prior"]);
  assert.equal(await readFile(join(alias, "prior"), "utf8"), "keep");
  assert.deepEqual((await readdir(root)).sort(), ["alias", "results"]);
});
