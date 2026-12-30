import type { FleetPlan } from "./fleet-plan.js";
import { verifyPlan, type Receipt } from "./fleet-report.js";
import { HostError, maxPlan, type HostJob, type HostShard } from "./host-model.js";

export type Assignment = HostShard & {
  lease?: string;
  session?: string;
  expires?: number;
  slot?: number;
  priority: number;
  receipt?: Receipt;
  repeatableFailure?: boolean;
};
export type Job = Omit<HostJob, "shards"> & {
  shards: Assignment[];
  epoch?: string;
  rerunScope?: "failed";
  machines: number;
  projectDigest: string;
  artifactDigest: string;
};

// Status reads never load full reports. Only publish a saved count consistent
// with its verified receipt and verdict. Older journals may have no count.
function progress(job: Job, shard: Assignment) {
  const { state, receipt, tests, passedTests } = shard;
  if (
    passedTests !== undefined &&
    Number.isSafeInteger(passedTests) &&
    passedTests >= 0 &&
    receipt &&
    receipt.planDigest === job.digest &&
    (receipt.exitCode === 0 || (state === "failed" && receipt.exitCode === 1)) &&
    receipt.finishedAt <= job.deadline &&
    ((state === "passed" && passedTests === tests) || (state === "failed" && passedTests < tests))
  )
    return { passedTests };
  return {};
}

export function summary(job: Job, epoch?: string): HostJob {
  const { id, target, createdAt, deadline, digest, tests, status } = job;
  return {
    id,
    target,
    createdAt,
    schedule: job.schedule,
    machines: job.machines,
    reserveMs: job.reserveMs,
    learnedTests: job.learnedTests,
    rerunOf: job.rerunOf,
    ...(job.failureSubset && { failureSubset: true }),
    ...(job.status === "failed" &&
      job.shards.every(
        (s) =>
          progress(job, s).passedTests !== undefined &&
          (s.state === "passed" || s.repeatableFailure),
      ) && {
        failedRerunTests: job.shards.reduce((n, s) => n + s.tests - s.passedTests!, 0),
      }),
    rerunJobId: job.rerunJobId,
    rerunBlocked: job.epoch === epoch ? undefined : "restored",
    selectionDigest: job.selectionDigest,
    prunedAt: job.prunedAt,
    deadline,
    digest,
    tests,
    status,
    shards: job.shards.map((shard) => {
      const { index, state, worker, tests, updatedAt, reason } = shard;
      const estimateMs = Math.ceil(shard.priority);
      return {
        index,
        state,
        worker,
        tests,
        updatedAt,
        reason,
        startedAt: shard.startedAt,
        estimateMs:
          Number.isSafeInteger(estimateMs) && estimateMs > 0 && estimateMs <= 864_086_400_000
            ? estimateMs
            : undefined,
        ...progress(job, shard),
      };
    }),
  };
}
export function status(job: Job): HostJob["status"] {
  if (job.status === "cancelled" || job.status === "expired") return job.status;
  if (job.shards.some((s) => s.state === "reserved" || s.state === "running")) return "running";
  if (job.shards.some((s) => s.state === "queued")) return "queued";
  if (job.shards.some((s) => s.state === "blocked")) return "blocked";
  return job.shards.every((s) => s.state === "passed") ? "passed" : "failed";
}
export function document(plan: FleetPlan, digest: string) {
  try {
    verifyPlan(plan, digest);
    if (plan.version !== 1 || Buffer.byteLength(JSON.stringify(plan)) > maxPlan) throw Error();
  } catch {
    throw new HostError("Supply a verified shared-format fleet plan.", 400);
  }
}

// Reruns are manual. Keep the exact inventory, build, runner, partition
// and original time budget, without claiming another scheduled window.
export function repeatPlan(job: Job, plan: FleetPlan, now: number): FleetPlan {
  const createdAt = Math.max(now, plan.createdAt + 1);
  const budget = plan.deadline - (job.schedule?.start ?? plan.createdAt);
  return { ...plan, createdAt, deadline: createdAt + budget };
}
