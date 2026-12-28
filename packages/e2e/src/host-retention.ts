import { fingerprint, sha, type FleetPlan } from "./fleet-plan.js";
import { inspect, type Receipt } from "./fleet-report.js";
import {
  ensureHost,
  hostName,
  HostError,
  maxReport,
  type HostJob,
  type HostShard,
} from "./host-model.js";
import type { HostTransaction } from "./host-storage.js";

type StoredJob = Omit<HostJob, "shards"> & {
  shards: (HostShard & { expires?: number; receipt?: Receipt })[];
};
const inconsistent = "Inconsistent evidence. Inspect the coordinator journal before pruning.";

function parse<T>(value: string | undefined): T {
  ensureHost(value, inconsistent, 409);
  try {
    return JSON.parse(value);
  } catch {
    throw new HostError(inconsistent);
  }
}

async function protectedJobs(tx: HostTransaction) {
  const ids = new Set((await tx.keys("live:")).map((key) => key.slice("live:".length)));
  for (const key of await tx.keys("worker:")) {
    const slot = parse<{ active?: { jobId: string } }>(await tx.get(key));
    if (slot.active !== undefined) {
      ensureHost(hostName(slot.active?.jobId), inconsistent, 409);
      ids.add(slot.active.jobId);
    }
  }
  return ids;
}

function candidate(job: StoredJob, before: number) {
  return (
    job.status === "passed" &&
    job.prunedAt === undefined &&
    Array.isArray(job.shards) &&
    job.shards.length > 0 &&
    job.shards.length <= 128 &&
    job.shards.every(
      (s, i) =>
        s?.state === "passed" &&
        s.index === i + 1 &&
        s.expires === undefined &&
        s.reason === undefined &&
        s.receipt &&
        Number.isSafeInteger(s.updatedAt) &&
        s.updatedAt >= 0 &&
        s.updatedAt < before,
    )
  );
}

// Archived runs can use a different runner version from today's executable.
// Compare to the immutable plan that was admitted and verified for this job.
async function verifyReports(tx: HostTransaction, job: StoredJob) {
  const plan = parse<FleetPlan>(await tx.get("plan:" + job.id));
  ensureHost(
    plan?.version === 1 &&
      fingerprint(plan) === job.digest &&
      plan.createdAt === job.createdAt &&
      plan.deadline === job.deadline &&
      plan.target === job.target &&
      Array.isArray(plan.shards) &&
      plan.shards.length === job.shards.length &&
      job.tests === job.shards.reduce((n, s) => n + s.tests, 0),
    inconsistent,
    409,
  );
  const reports: string[] = [];
  for (const shard of job.shards) {
    const expected = plan.shards[shard.index - 1];
    const key = "report:" + job.id + ":" + shard.index;
    const raw = await tx.get(key);
    ensureHost(
      expected?.index === shard.index &&
        expected.ids?.length === shard.tests &&
        shard.tests > 0 &&
        raw &&
        raw.length <= Math.ceil(maxReport / 3) * 4,
      inconsistent,
      409,
    );
    const bytes = Buffer.from(raw, "base64");
    ensureHost(bytes.length <= maxReport && bytes.toString("base64") === raw, inconsistent, 409);
    let verdict;
    try {
      // Recheck the complete receipt, SHA-256, selected tests and clean exit.
      verdict = inspect(plan, expected, shard.receipt!, bytes);
    } catch {
      throw new HostError(inconsistent);
    }
    ensureHost(
      verdict.status === "passed" &&
        (shard.passedTests === undefined || shard.passedTests === verdict.tests.length),
      inconsistent,
      409,
    );
    const marker = parse<{ id: string; index: number }>(
      await tx.get("execution:" + sha(verdict.runId)),
    );
    ensureHost(marker?.id === job.id && marker.index === shard.index, inconsistent, 409);
    reports.push(key);
  }
  return reports;
}

/** Preview or prune one verified job per transaction. Counts refer to jobs.
 * More means another candidate needs a separate verification pass. */
export async function pruneEvidence(
  tx: HostTransaction,
  before: number,
  confirmed = false,
): Promise<{ eligible: number; deleted: number; more: boolean }> {
  const now = await tx.now();
  ensureHost(
    Number.isSafeInteger(before) && before > 0 && before <= now,
    "Choose a positive evidence cutoff no later than the coordinator time.",
  );
  const protectedIds = await protectedJobs(tx);
  let first: StoredJob | undefined,
    more = false;
  for (const key of await tx.keys("job:")) {
    const id = key.slice("job:".length);
    if (protectedIds.has(id)) continue;
    const job = parse<StoredJob>(await tx.get(key));
    ensureHost(hostName(id) && job?.id === id, inconsistent, 409);
    if (!candidate(job, before)) continue;
    if ((await tx.get("incident:pending:" + id)) !== undefined) continue;
    const events = parse<{ action: string }[]>((await tx.get("events:" + id)) ?? "[]");
    ensureHost(Array.isArray(events), inconsistent, 409);
    if (events.some((e) => e.action === "held" || e.action === "invalidated")) continue;
    if (first) {
      more = true;
      break;
    }
    first = job;
  }
  if (!first) return { eligible: 0, deleted: 0, more: false };
  const reports = await verifyReports(tx, first);
  if (confirmed !== true) return { eligible: 1, deleted: 0, more };
  for (const key of reports) await tx.remove(key);
  first.prunedAt = now;
  await tx.put("job:" + first.id, JSON.stringify(first));
  return { eligible: 1, deleted: 1, more };
}
