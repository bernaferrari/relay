import type { Report } from "e2e";
import type { FleetPlan } from "./fleet-plan.js";
import { inspect, type Receipt } from "./fleet-report.js";
import type { Job } from "./host-job.js";
import { ensureHost, HostError, isHash, isHostId, type HostAction } from "./host-model.js";

type Results = Report["run"]["results"];
type Verdict = ReturnType<typeof inspect>;

// The browser may request a scope, never supply case IDs, titles, filters or plans.
export function checkRerun(action: Extract<HostAction, { action: "rerun" }>) {
  ensureHost(
    Object.keys(action).length === (action.scope === "failed" ? 5 : 4) &&
      (action.scope === undefined || action.scope === "failed") &&
      isHostId(action.requestId) &&
      isHash(action.digest),
  );
}

// An unclean attempt is not necessarily an assertion failure. Reject interrupted
// tests, cleanup errors, explicit skips and retries. A serial failure brings along
// the whole verified session, including predecessors and dependent skips.
export function failureIds(result: Verdict, rows: Results) {
  if (result.infrastructure || result.late || result.exitCode !== 1) return;
  const failures = new Set<string>();
  const groups = new Set<string>();
  for (const row of rows) {
    if (
      row.attempts.length > 1 ||
      row.attempts.some((a) => a.cleanup !== "complete" || a.secondaryErrors.length > 0)
    )
      return;
    if (row.kind !== "test" || (row.status !== "failed" && row.status !== "timed-out")) continue;
    if (row.attempts.length !== 1 || row.expectedFailure !== undefined) return;
    failures.add(row.id);
    if (row.serialGroupId) groups.add(row.serialGroupId);
  }
  for (const row of rows) {
    if (row.kind === "test" && row.serialGroupId && groups.has(row.serialGroupId))
      failures.add(row.id);
  }
  if (!failures.size || result.tests.some((test) => failures.has(test.id) === test.clean)) return;
  return failures;
}

// Re-read retained reports in the same transaction that creates the successor.
// Batches keep their internal order and conservative duration estimates. Each
// selected batch becomes one upstream selection, with independent worker slots.
export async function failurePlan(
  job: Job,
  plan: FleetPlan,
  evidence: (index: number) => Promise<{ receipt: Receipt; report: string }>,
) {
  ensureHost(
    job.status === "failed" && job.shards.length === plan.shards.length,
    "Only complete runs with verified failures can be narrowed.",
    409,
  );
  const shards: FleetPlan["shards"] = [];
  for (const shard of plan.shards) {
    const stored = job.shards[shard.index - 1]!;
    ensureHost(
      stored &&
        stored.index === shard.index &&
        stored.tests === shard.ids.length &&
        (stored.state === "passed" || stored.state === "failed"),
      "Incomplete batch.",
      409,
    );
    const { receipt, report } = await evidence(shard.index);
    let rows: Results = [];
    let verdict: Verdict;
    try {
      verdict = inspect(plan, shard, receipt, Buffer.from(report, "base64"), {
        capture(selected) {
          rows = [...selected];
        },
      });
    } catch {
      throw new HostError("The retained report no longer matches its receipt.", 409);
    }
    ensureHost(
      verdict.status === stored.state &&
        !verdict.infrastructure &&
        !verdict.late &&
        verdict.tests.filter((test) => test.clean).length === stored.passedTests,
      "Run evidence changed or is incomplete.",
      409,
    );
    if (stored.state === "passed") continue;
    const failed = failureIds(verdict, rows);
    ensureHost(failed, "This batch needs review before a full rerun.", 409);
    shards.push({
      index: shards.length + 1,
      ids: shard.ids.filter((id) => failed.has(id)),
      estimateMs: shard.estimateMs,
    });
  }
  ensureHost(shards.length, "No verified failures to rerun.", 409);
  const narrowed = { ...plan, failureSource: job.digest, shards };
  if (plan.timing) narrowed.timing = { ...plan.timing, learnedTests: 0 };
  return narrowed;
}

export function checkRerunSource(
  source: Job,
  live: boolean,
  epoch: string | undefined,
  workers: Iterable<import("./host-workers.js").Slot>,
) {
  ensureHost(
    !live &&
      source.status !== "queued" &&
      source.status !== "running" &&
      source.prunedAt === undefined &&
      source.epoch === epoch,
    "Choose a completed run from the current coordinator with retained evidence.",
    409,
  );
  ensureHost(
    ![...workers].some((w) => w.active?.jobId === source.id),
    "Inspect and release held assignments before rerunning.",
    409,
  );
}
