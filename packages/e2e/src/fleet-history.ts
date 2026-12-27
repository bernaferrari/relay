import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type { Report } from "e2e";
import { fingerprint, sha, type FleetPlan } from "./fleet-plan.js";
import { inspectPart, part, readPlan } from "./fleet-report.js";

type Outcome = "passed" | "failed" | "inconclusive" | "missing";
type Observation = { state: Outcome; durationMs: number | null; shard: number };
type Input = { runs: string[] } | { pool: string; limit?: number };
type Result = Report["run"]["results"][number];
const publicId = (id: string) => (/^[a-f0-9]{64}$/.test(id) ? id : sha(id));

function percentile(data: number[], p: number) {
  if (!data.length) return null;
  return data.slice().sort((a, b) => a - b)[Math.ceil(p * data.length) - 1]!;
}

async function paths(input: Input) {
  if ("runs" in input) {
    if (!input.runs.length || input.runs.length > 30) throw Error("Choose 1–30 runs");
    return input.runs;
  }
  const n = input.limit ?? 30;
  if (!Number.isInteger(n) || n < 1 || n > 30) throw Error("Choose 1–30 runs");
  const candidates = (await readdir(input.pool, { withFileTypes: true }))
    .filter((d) => d.isDirectory() && /^\d{4}-\d\d-\d\dT\d\d-\d\dZ$/.test(d.name))
    .map((d) => join(input.pool, d.name))
    .sort()
    .slice(-n);
  if (!candidates.length) throw Error("No scheduled runs");
  return candidates;
}

// A changed verdict means little if a setup failed, a retry ran, a timeout
// occurred outside the test, or the target was unavailable. Count those separately.
function conclusive(result: Result, target: string) {
  const [attempt] = result.attempts;
  return (
    result.kind === "test" &&
    result.targetId === target &&
    !result.skip &&
    result.attempts.length === 1 &&
    !result.expectedFailure &&
    attempt &&
    !attempt.skip &&
    !attempt.expectedFailure &&
    attempt.cleanup === "complete" &&
    !attempt.secondaryErrors.length &&
    Number.isFinite(attempt.durationMs) &&
    attempt.durationMs >= 0 &&
    ((result.status === "passed" && attempt.status === "passed" && !attempt.error) ||
      (result.status === "failed" &&
        attempt.status === "failed" &&
        attempt.error?.phase === "body" &&
        attempt.error.category === "test"))
  );
}

async function sample(run: string, plan: FleetPlan, receipts: Set<string>) {
  const cases = new Map<string, Observation>();
  const counts = { passed: 0, failed: 0, inconclusive: 0, missing: 0 };
  const durations: number[] = [],
    overhead: number[] = [];
  let end = plan.createdAt,
    failed = false,
    incomplete = false;
  for (const shard of plan.shards) {
    const comparable = new Set<string>();
    const result = await inspectPart(part(run, shard.index), plan, shard, {
      capture(rows) {
        for (const row of rows) {
          if (conclusive(row, plan.target)) comparable.add(row.id);
        }
      },
    });
    if (!("tests" in result)) {
      incomplete = true;
      counts.missing += shard.ids.length;
      for (const id of shard.ids)
        cases.set(id, { state: "missing", durationMs: null, shard: shard.index });
      continue;
    }
    if (receipts.has(result.runId)) throw Error("Repeated evidence");
    receipts.add(result.runId);
    end = Math.max(result.finishedAt, end);
    failed ||= result.status === "failed";
    const usable =
      !result.late &&
      !result.infrastructure &&
      (result.status === "passed" || (result.exitCode === 1 && result.tests.some((t) => !t.clean)));
    let measured = 0;
    for (const t of result.tests) {
      const state =
        !usable || !comparable.has(t.id) ? "inconclusive" : t.clean ? "passed" : "failed";
      const durationMs = state === "passed" ? t.durationMs : null;
      counts[state]++;
      if (durationMs !== null) {
        durations.push(durationMs);
        measured += durationMs;
      }
      cases.set(t.id, { state, durationMs, shard: shard.index });
    }
    if (result.status === "passed") overhead.push(Math.max(0, result.elapsedMs - measured));
  }
  if (fingerprint(plan) !== fingerprint(await readPlan(run))) throw Error("Plan changed");
  const status = incomplete ? "incomplete" : failed ? "failed" : "passed";
  return {
    plan,
    cases,
    durations,
    overhead,
    stats: {
      createdAt: plan.createdAt,
      planId: fingerprint(plan),
      build: plan.artifactDigest,
      project: plan.projectDigest,
      inventory: plan.inventoryDigest,
      machines: plan.machines,
      shards: plan.shards.length,
      planned: cases.size,
      status,
      ...counts,
      elapsedMs: incomplete ? null : end - plan.createdAt,
      p50Ms: percentile(durations, 0.5),
      p95Ms: percentile(durations, 0.95),
    },
  };
}

export async function fleetHistory(input: Input) {
  const plans = await Promise.all(
    (await paths(input)).map(async (run) => ({ run, plan: await readPlan(run) })),
  );
  plans.sort((a, b) => a.plan.createdAt - b.plan.createdAt);
  const receipts = new Set<string>();
  const runs = [];
  for (const { run, plan } of plans) {
    if (
      plan.target !== plans[0].plan.target ||
      plan.createdAt === runs.at(-1)?.plan.createdAt ||
      !Number.isFinite(+new Date(plan.createdAt))
    )
      throw Error("Choose distinct run times for one target");
    runs.push(await sample(run, plan, receipts));
  }
  const latest = runs.at(-1)!;
  const previous = runs.at(-2);
  const sameProject = runs.filter((r) => r.plan.projectDigest === latest.plan.projectDigest);
  const sameBuild = sameProject.filter((r) => r.plan.artifactDigest === latest.plan.artifactDigest);
  // Never mix an earlier artifact or a smaller selection into the latest pilot's estimate.
  const pilot = sameBuild.filter(
    (r) =>
      r.plan.inventoryDigest === latest.plan.inventoryDigest &&
      r.stats.status === "passed" &&
      r.stats.passed === r.stats.planned,
  );
  const durations = pilot.flatMap((r) => r.durations);
  const overhead = pilot.flatMap((r) => r.overhead);
  const changes = previous
    ? {
        build: previous.plan.artifactDigest !== latest.plan.artifactDigest,
        project: previous.plan.projectDigest !== latest.plan.projectDigest,
        selection: previous.plan.inventoryDigest !== latest.plan.inventoryDigest,
      }
    : null;
  const rows = [];
  let regressions = 0,
    recurring = 0,
    mixed = 0,
    slowdowns = 0,
    dropped = 0,
    added = 0;
  for (const id of new Set([...latest.cases.keys(), ...(previous?.cases.keys() ?? [])])) {
    const current = latest.cases.get(id);
    const before = previous?.cases.get(id);
    if (!current) dropped++;
    if (previous && !before) added++;
    const baseline = sameProject.slice(0, -1).flatMap((r) => {
      const ms = r.cases.get(id)?.durationMs;
      return ms == null ? [] : [ms];
    });
    const median = baseline.length >= 3 ? percentile(baseline, 0.5) : null;
    const slower =
      median !== null &&
      current?.durationMs != null &&
      current.durationMs >= median + 1000 &&
      current.durationMs >= median * 1.5;
    const regression =
      current?.state === "failed" && before?.state === "passed" && !changes?.project;
    const failureCount = sameProject.filter((r) => r.cases.get(id)?.state === "failed").length;
    const repeated = current?.state === "failed" && failureCount >= 2;
    const identical = sameBuild.map((r) => r.cases.get(id)?.state);
    const inconsistent = !!current && identical.includes("failed") && identical.includes("passed");
    if (slower) slowdowns++;
    if (regression) regressions++;
    if (repeated) recurring++;
    if (inconsistent) mixed++;
    const flags = [
      ...(!current ? ["dropped"] : []),
      ...(current?.state === "missing" ? ["missing"] : []),
      ...(current?.state === "inconclusive" ? ["inconclusive"] : []),
      ...(regression ? ["regression"] : []),
      ...(repeated ? ["recurring"] : []),
      ...(inconsistent ? ["mixed"] : []),
      ...(slower ? ["slower"] : []),
      ...(current?.state === "failed" && !regression && !repeated ? ["failed"] : []),
    ];
    if (flags.length)
      rows.push({
        id: publicId(id),
        flags,
        latest: current?.state ?? "unplanned",
        shard: current?.shard ?? null,
        durationMs: current?.durationMs ?? null,
        medianMs: median,
        failureCount,
        timeline: runs.map((r) => r.cases.get(id)?.state ?? "unplanned"),
      });
  }
  const rank = (row: { flags: string[]; latest: string }) =>
    row.flags.includes("regression")
      ? 0
      : row.latest === "failed"
        ? 1
        : row.latest === "passed"
          ? 3
          : 2;
  rows.sort(
    (a, b) => rank(a) - rank(b) || b.failureCount - a.failureCount || a.id.localeCompare(b.id),
  );
  return {
    version: 1,
    runs: runs.map((r) => r.stats),
    changes,
    latest: {
      regressions,
      recurring,
      mixed,
      slowdowns,
      dropped,
      added,
      missing: latest.stats.missing,
      inconclusive: latest.stats.inconclusive,
    },
    pilot: {
      runs: pilot.length,
      cases: durations.length,
      p50Ms: percentile(durations, 0.5),
      p95Ms: percentile(durations, 0.95),
      p95OverheadMs: percentile(overhead, 0.95),
    },
    rows,
  };
}
export type FleetHistory = Awaited<ReturnType<typeof fleetHistory>>;
