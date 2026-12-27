import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fleetHistory } from "./fleet-history.js";
import { historyPage } from "./fleet-history-view.js";
import { fingerprint, runnerVersion, sha } from "./fleet-plan.js";

async function root(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "relay-history-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

type Outcome = "passed" | "failed" | "retry" | "cleanup" | "late" | "missing" | "infra" | "slow";
async function fixture(
  dir: string,
  seq: number,
  outcomes: Outcome[],
  opts: { project?: string; artifact?: string; upstream?: string; target?: string } = {},
) {
  const run = join(dir, "2026-12-25T" + String(seq).padStart(2, "0") + "-00Z");
  await mkdir(run);
  const target = opts.target ?? "macOS";
  const start = Date.UTC(2026, 11, 25, seq);
  const shards = outcomes.map((_, i) => ({
    index: i + 1,
    ids: ["private-id-" + i],
    estimateMs: 1000,
  }));
  const plan = {
    runner: runnerVersion,
    version: 1,
    target,
    machines: 3,
    createdAt: start,
    deadline: start + 30000,
    artifactDigest: sha(opts.artifact ?? "app-build"),
    projectDigest: sha(opts.project ?? "project-code"),
    inventoryDigest: fingerprint(shards),
    shards,
  };
  const write = async (name: string, value: unknown) =>
    writeFile(join(run, name), JSON.stringify(value));
  const planDigest = fingerprint(plan);
  await write("plan.json", { plan, digest: planDigest });
  await write("summary.json", { status: "passed", note: "private-misleading-payload" });
  for (const [i, outcome] of outcomes.entries()) {
    if (outcome === "missing") continue;
    const shard = shards[i],
      index = shard.index;
    const durationMs = outcome === "slow" ? 2500 : 1000;
    const finishedAt = start + durationMs + 100;
    const path = "shard-" + index + "/";
    await mkdir(join(run, path));
    const owner = {
      planDigest,
      slot: (i % 3) + 1,
      startedAt: start,
      artifactDirectory: ".relay/fleet-000000",
    };
    const failed = outcome === "failed" || outcome === "infra";
    const status = failed ? "failed" : "passed";
    const attempt = {
      status,
      durationMs,
      cleanup: outcome === "cleanup" ? "partial" : "complete",
      secondaryErrors: [],
      steps: [],
      ...(failed
        ? {
            error: {
              phase: "body",
              category: outcome === "infra" ? "infrastructure" : "test",
              message: "private-error",
            },
          }
        : {}),
    };
    const result = {
      kind: "test",
      targetId: target,
      id: shard.ids[0],
      selected: true,
      titlePath: ["private-title"],
      file: "private-file",
      status,
      attempts: outcome === "retry" ? [attempt, attempt] : [attempt],
    };
    const data = {
      schemaVersion: "report-1",
      run: {
        id: (opts.upstream ?? seq) + "-private-" + index,
        shard: { index, total: shards.length },
        status,
        runner: { name: "e2e", version: runnerVersion },
        errors: [],
        targets: [{ id: target }],
        startedAt: new Date(start).toISOString(),
        finishedAt: new Date(finishedAt).toISOString(),
        exitCode: failed ? 1 : 0,
        results: [result],
      },
    };
    await write(path + "owner.json", owner);
    await write(path + "result.json", {
      ...owner,
      exitCode: data.run.exitCode,
      finishedAt: outcome === "late" ? start + 31000 : finishedAt,
      sha256: fingerprint(data),
    });
    await write(path + "report.json", data);
  }
  return run;
}

test("compare like inputs only, time complete pilots and keep private test data on the worker", async (t) => {
  const pool = await root(t);
  const a = await fixture(pool, 1, ["passed", "passed", "passed", "passed"]);
  const b = await fixture(pool, 2, ["failed", "passed", "passed", "passed"]);
  const c = await fixture(pool, 3, ["passed", "passed", "passed", "passed"]);
  const d = await fixture(pool, 4, ["failed", "slow", "passed", "passed"]);
  const report = await fleetHistory({ runs: [c, b, d, a] });
  assert.deepEqual(report, await fleetHistory({ pool }));
  assert.equal(report.latest.mixed, 1);
  assert.equal(report.latest.regressions, 1);
  assert.equal(report.latest.recurring, 1);
  assert.equal(report.latest.slowdowns, 1);
  assert.equal(report.rows[0].id, sha("private-id-0"));
  assert.deepEqual(report.rows[0].timeline, ["passed", "failed", "passed", "failed"]);
  assert.deepEqual(report.pilot, {
    runs: 2,
    cases: 8,
    p50Ms: 1000,
    p95Ms: 1000,
    p95OverheadMs: 100,
  });
  assert.equal(report.runs.at(-1)?.p95Ms, 2500);
  const page = historyPage(report);
  assert.doesNotMatch(page + JSON.stringify(report), /private-|app-build|project-code|https?:\/\//);
  assert.match(page, /script-src 'sha256-/);
  assert.match(await readFile(join(d, "summary.json"), "utf8"), /private-misleading-payload/);
});

test("input changes, late results, cleanup failures and absent evidence cannot imply instability", async (t) => {
  const pool = await root(t);
  const a = await fixture(pool, 1, ["passed", "passed"]);
  const b = await fixture(pool, 2, ["failed", "passed"], { artifact: "new-build" });
  const c = await fixture(pool, 3, ["passed", "passed"], {
    artifact: "new-build",
    project: "revised",
  });
  const d = await fixture(pool, 4, ["retry", "cleanup", "missing", "infra", "late"], {
    project: "revised",
  });
  const changed = await fleetHistory({ runs: [a, b] });
  assert.equal(changed.latest.mixed, 0);
  assert.equal(changed.latest.regressions, 1);
  assert.equal(changed.pilot.cases, 0);
  const latest = await fleetHistory({ pool, limit: 2 });
  assert.deepEqual(latest.changes, { build: true, project: false, selection: true });
  assert.deepEqual(latest.latest, {
    added: 3,
    dropped: 0,
    inconclusive: 4,
    missing: 1,
    mixed: 0,
    regressions: 0,
    recurring: 0,
    slowdowns: 0,
  });
  assert.equal(latest.runs.at(-1)?.status, "incomplete");
  assert.equal(latest.runs.at(-1)?.elapsedMs, null);
  await writeFile(join(c, "shard-1/report.json"), "{}");
  assert.equal((await fleetHistory({ runs: [c] })).latest.missing, 1);
  const e = await fixture(pool, 5, ["failed"]);
  const dropped = await fleetHistory({ runs: [d, e] });
  assert.equal(dropped.latest.dropped, 4);
  assert.equal(dropped.latest.regressions, 0);
  assert.equal(dropped.latest.mixed, 0);
});

test("reject reused evidence, duplicate plans, mixed targets and unbounded history", async (t) => {
  const dir = await root(t);
  const a = await fixture(dir, 1, ["passed"], { upstream: "common" });
  const b = await fixture(dir, 2, ["passed"], { upstream: "common" });
  const c = await fixture(dir, 3, ["passed"], { target: "other" });
  await assert.rejects(fleetHistory({ runs: [a, b] }), /Repeated/);
  await assert.rejects(fleetHistory({ runs: [a, a] }), /distinct/);
  await assert.rejects(fleetHistory({ runs: [a, c] }), /target/);
  await assert.rejects(fleetHistory({ pool: dir, limit: 31 }), /30 runs/);
});

test("CLI exports private snapshots once without touching the source directory", async (t) => {
  const dir = await root(t);
  const a = await fixture(dir, 1, ["passed"]);
  const html = join(dir, "view.html"),
    json = join(dir, "view.json");
  const files = await readdir(a);
  const cli = () =>
    promisify(execFile)(process.execPath, [
      "--import",
      "tsx",
      join(import.meta.dirname, "../scripts/history.ts"),
      "--pool",
      dir,
      "--html",
      html,
      "--out",
      json,
    ]);
  await cli();
  assert.equal(JSON.parse(await readFile(json, "utf8")).pilot.cases, 1);
  assert.match(await readFile(html, "utf8"), /Run history/);
  await assert.rejects(cli(), { code: 3 });
  assert.deepEqual(await readdir(a), files);
});
