import { indexResults } from "./host-inspection.js";
import type { Report } from "e2e";
import { recordTiming } from "./host-timing.js";
import { recordShard, invalidateIncidents } from "./host-incidents.js";
import { inspect, type Receipt } from "./fleet-report.js";
import { failureIds } from "./host-failures.js";
import { verifiedPassCount } from "./host-cases.js";
import { summary, type Assignment, type Job } from "./host-job.js";
import { ensureHost, HostError, maxReport } from "./host-model.js";
import type { HostJournal } from "./host-journal.js";

/** Verify a receipt before indexing any bytes. All updates including duplicate
 * invalidation, worker release and incident accounting share the caller's journal. */
export async function completeShard(
  journal: HostJournal,
  job: Job,
  shard: Assignment,
  receipt: Receipt,
  report: Buffer,
) {
  ensureHost(
    receipt && receipt.slot === shard.slot && report?.length && report.length <= maxReport,
  );
  const plan = await journal.plan(job);
  let verdict;
  let selected: Report["run"]["results"] = [];
  try {
    verdict = inspect(plan, plan.shards[shard.index - 1]!, receipt, report, {
      capture(rows) {
        selected = [...rows];
      },
    });
  } catch {
    throw new HostError("Evidence failed the original fleet checks.", 400);
  }
  ensureHost(verdict.tests.length === shard.tests, "Stored batch does not match its plan.", 500);
  const prior = await journal.storeReport(verdict.runId, job.id, shard.index, report);
  if (prior) {
    const previous = prior.id === job.id ? job : await journal.getJob(prior.id);
    const duplicate = previous.shards[prior.index - 1]!;
    duplicate.state = "blocked";
    delete duplicate.passedTests;
    duplicate.reason = "Upstream execution ID reused.";
    duplicate.updatedAt = journal.now;
    await journal.event({
      action: "invalidated",
      jobId: previous.id,
      index: duplicate.index,
      worker: duplicate.worker,
    });
    if (previous !== job) await journal.save(previous);
    await journal.release(shard, "Upstream execution ID reused. Inspect the original report.");
  } else {
    const { slot, startedAt, finishedAt, exitCode, planDigest, sha256, artifactDirectory } =
      receipt;
    shard.receipt = {
      slot,
      startedAt,
      finishedAt,
      exitCode,
      planDigest,
      sha256,
      artifactDirectory,
    };
    shard.state = verdict.status;
    shard.passedTests = verifiedPassCount(verdict);
    if (failureIds(verdict, selected)) shard.repeatableFailure = true;
    await indexResults(journal.tx, job.id, verdict);
    const unsafe =
      verdict.infrastructure ||
      selected.some((row) =>
        row.attempts.some(
          (attempt) => attempt.cleanup !== "complete" || attempt.secondaryErrors.length > 0,
        ),
      );
    await journal.release(
      shard,
      unsafe ? "Review setup, cleanup and runner errors before releasing the worker." : undefined,
      unsafe,
    );
    await recordTiming(journal.tx, job, plan);
  }
  await journal.save(job);
  if (prior) {
    await invalidateIncidents(journal.tx, prior.id);
    await invalidateIncidents(journal.tx, job.id);
  } else await recordShard(journal.tx, summary(job, journal.epoch), plan, verdict, selected);
  return { state: shard.state };
}
