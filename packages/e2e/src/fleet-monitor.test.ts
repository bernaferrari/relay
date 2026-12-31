import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fingerprint, runnerVersion } from "./fleet-plan.js";
import { readMonitor, monitorSnapshot, monitorExitCode } from "./fleet-monitor.js";
import { monitorPage } from "./fleet-monitor-view.js";
import { startMonitor } from "./fleet-monitor-server.js";
import { selectionDigest } from "./fleet-selection.js";
import { capacity } from "@relay/protocol/desktop-suite";

test("capacity includes per-shard setup, a reserve and the loss of one slot after planning", () => {
  const estimate = capacity(800, 60, 5, 180, 20, 20, 10);
  assert.deepEqual(estimate, { slots: 5, shards: 40, needed: 10360, spare: 440, fits: true });
  assert.deepEqual(capacity(800, 60, 5, 180, 20, 20, 10, 1), {
    slots: 4,
    shards: 40,
    needed: 12800,
    spare: -2000,
    fits: false,
  });
  assert.equal(capacity(800, 60, 0, 180, 20, 20, 10)?.needed, null);
  assert.equal(capacity(800, 60, 1, 180, 20, 20, 180), null);
  assert.equal(capacity(800, NaN, 1, 180, 20, 20, 10), null);
  assert.equal(capacity(5, 10, 3, 1, 2, 0, 0)?.needed, 20);
});

test("scheduled monitor recognizes stale workers, hides secrets and never writes, resumes or reassigns", async (t) => {
  const pool = await mkdtemp(join(tmpdir(), "relay-watch-"));
  t.after(() => rm(pool, { recursive: true, force: true }));
  assert.equal(await readMonitor({ pool }), null);
  const run = join(pool, "2026-12-27T00-00Z");
  const slot = join(run, "slot-1");
  await mkdir(slot, { recursive: true });
  const now = Date.now();
  const plan = {
    version: 1,
    runner: runnerVersion,
    target: "macOS",
    createdAt: now,
    deadline: now + 60000,
    projectDigest: fingerprint("p"),
    artifactDigest: fingerprint("a"),
    inventoryDigest: fingerprint("i"),
    machines: 1,
    shards: [{ index: 1, ids: ["private-test"], estimateMs: 1000 }],
  };
  await writeFile(join(run, "plan.json"), JSON.stringify({ plan, digest: fingerprint(plan) }));
  assert.equal((await readMonitor({ pool }, now))?.state, "waiting");
  await mkdir(join(run, "shard-1"));
  await writeFile(
    join(run, "shard-1", "owner.json"),
    JSON.stringify({ slot: 1, startedAt: now, artifactDirectory: "private-dir" }),
  );
  await writeFile(join(slot, "worker.json"), JSON.stringify({ seenAt: now }));
  const current = await readMonitor({ pool }, now);
  assert.equal(current?.state, "running");
  assert.ok(current);
  assert.equal(monitorExitCode(current), 2);
  assert.equal(monitorExitCode({ ...current, state: "passed", unclean: 0 }), 0);
  assert.equal(monitorExitCode({ ...current, state: "passed", unclean: 1 }), 3);
  assert.equal(monitorExitCode({ ...current, state: "passed", rehearsal: true }), 3);
  assert.equal(current?.findings.length, 0);
  assert.equal(current?.slots[0].state, "online");
  const stale = await readMonitor({ pool }, now + 25000);
  assert.equal(stale?.state, "incomplete");
  assert.equal(stale?.slots[0].state, "interrupted");
  assert.equal(stale?.findings[0].kind, "unfinished");
  assert.equal(stale?.completed, 0);
  assert.ok(stale);
  assert.equal(monitorExitCode(stale), 3);
  assert.equal(monitorExitCode({ ...stale, state: "failed" }), 3);
  assert.equal(
    monitorExitCode({
      ...stale,
      state: "failed",
      findings: [{ ...stale.findings[0], kind: "assertion" }],
    }),
    1,
  );
  assert.doesNotMatch(monitorPage(stale), /private-dir|private-test|https?:\/\//);
  assert.deepEqual((await readdir(run)).sort(), ["plan.json", "shard-1", "slot-1"]);
  assert.deepEqual(await readdir(join(run, "shard-1")), ["owner.json"]);
});

test("suite monitoring never falls back to a prior window and checks the selected workload", async (t) => {
  const pool = await mkdtemp(join(tmpdir(), "relay-window-"));
  t.after(() => rm(pool, { recursive: true, force: true }));
  const suite = join(pool, "suite.json");
  const source = { pool, suite };
  await writeFile(suite, JSON.stringify({ version: 1, offsetMinutes: 15 }));
  const createdAt = Date.parse("2026-12-27T00:15:00Z");
  const run = join(pool, "2026-12-27T00-15Z");
  assert.equal((await monitorSnapshot(source, createdAt))?.state, "starting");
  await mkdir(run);
  const now = createdAt + 180000;
  assert.equal((await monitorSnapshot(source, now))?.state, "missing");
  assert.equal(monitorExitCode(await monitorSnapshot(source, now)), 3);
  assert.equal(monitorExitCode(await monitorSnapshot(source, createdAt)), 2);
  const planner = join(run + ".election", "planner");
  await mkdir(planner, { recursive: true });
  const dispatch = join(planner, "dispatch.json");
  await writeFile(dispatch, JSON.stringify({ failed: true }));
  assert.equal((await monitorSnapshot(source, createdAt))?.state, "blocked");
  const plan = {
    version: 1,
    runner: runnerVersion,
    target: "macOS",
    createdAt,
    deadline: createdAt + 180 * 60000,
    projectDigest: fingerprint("project"),
    artifactDigest: fingerprint("build"),
    inventoryDigest: fingerprint("cases"),
    machines: 1,
    shards: [{ index: 1, ids: ["example"], estimateMs: 60000 }],
  };
  await writeFile(join(run, "plan.json"), JSON.stringify({ plan, digest: fingerprint(plan) }));
  await writeFile(dispatch, JSON.stringify({ digest: fingerprint("different") }));
  assert.equal((await monitorSnapshot(source, now))?.state, "mismatch");
  await writeFile(dispatch, JSON.stringify({ digest: fingerprint(plan) }));
  assert.equal((await monitorSnapshot(source, now))?.state, "waiting");
  await writeFile(
    suite,
    JSON.stringify({ version: 1, offsetMinutes: 15, selectionDigest: selectionDigest(plan) }),
  );
  assert.equal((await monitorSnapshot(source, now))?.state, "waiting");
  await writeFile(
    suite,
    JSON.stringify({ version: 1, offsetMinutes: 15, selectionDigest: fingerprint("other cases") }),
  );
  assert.equal((await monitorSnapshot(source, now))?.state, "mismatch");
  await writeFile(suite, JSON.stringify({ version: 1, offsetMinutes: 15, minimumTests: 800 }));
  assert.equal((await monitorSnapshot(source, now))?.state, "mismatch");
  const next = now + 180 * 60000;
  const missing = await monitorSnapshot(source, next);
  assert.deepEqual(missing, { state: "missing", expectedAt: plan.deadline, observedAt: next });
  assert.doesNotMatch(monitorPage(missing), new RegExp(plan.artifactDigest.slice(0, 12)));
});

test("monitor serves just the chosen view and redacted snapshot to a local same-origin reader", async (t) => {
  const pool = await mkdtemp(join(tmpdir(), "relay-local-"));
  t.after(() => rm(pool, { recursive: true, force: true }));
  const { url, server } = await startMonitor({ pool });
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  assert.equal(new URL(url).hostname, "127.0.0.1");
  const response = await fetch(url);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.match(await response.text(), /script-src 'sha256-/);
  assert.equal(await (await fetch(url + "snapshot")).json(), null);
  assert.equal(
    (await fetch(url + "snapshot", { headers: { Origin: "https://example.org" } })).status,
    403,
  );
  assert.equal((await fetch(url, { method: "POST" })).status, 403);
  assert.equal((await fetch(url + "plan.json")).status, 404);
  assert.equal((await fetch(new URL("/", url))).status, 404);
});
