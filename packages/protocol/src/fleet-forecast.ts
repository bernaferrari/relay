import type { FleetJob, FleetWorker } from "./e2e-fleet.js";
import { availableTogether } from "./fleet-availability.js";

export type RunProjection = {
  state: "on-track" | "at-risk" | "late" | "waiting";
  planned: number;
  slots: number;
  learned: number;
  remainingMs: number | null;
  spareMs: number | null;
  finishAt: number | null;
  additionalSlots: number | null;
  overdueBatches: number;
};

// Use the same longest-first ordering as dispatch. In-flight work is fixed.
// A retiring worker can finish its own batch but cannot take another one.
function remaining(
  planned: number,
  ready: number,
  active: { ms: number; retiring: boolean }[],
  queued: number[],
) {
  if (active.length > planned) return null;
  const occupied = active.map((task) => task.ms);
  const finish = Math.max(0, ...occupied);
  if (!queued.length) return finish;
  const lanes = active.filter((task) => !task.retiring).map((task) => task.ms);
  const immediate = Math.min(planned - active.length, ready);
  for (let i = 0; i < immediate; i++) lanes.push(0);
  const replacements = active
    .filter((task) => task.retiring)
    .map((task) => task.ms)
    .sort((a, b) => a - b);
  lanes.push(...replacements.slice(0, ready - immediate));
  if (!lanes.length) return null;
  for (const duration of queued) {
    const index = lanes.indexOf(Math.min(...lanes));
    lanes[index] = lanes[index]! + duration;
  }
  return Math.max(finish, ...lanes);
}

/** Snapshot estimate for this plan alone. Do not count busy, mismatched,
 * offline or conflicting workers, or assume a split of an indivisible batch.
 * Null extra slots means the frozen plan cannot recover the desired reserve. */
export function projectRun(
  job: FleetJob,
  workers: FleetWorker[],
  now: number,
): RunProjection | undefined {
  if (!job.machines || (job.status !== "queued" && job.status !== "running")) return;
  const planned = job.machines;
  const active: { ms: number; retiring: boolean }[] = [];
  const queued: number[] = [];
  let overdueBatches = 0;
  for (const batch of job.shards) {
    if (batch.state !== "running" && batch.state !== "reserved" && batch.state !== "queued")
      continue;
    if (!batch.estimateMs) return;
    if (batch.state === "queued") {
      queued.push(batch.estimateMs);
      continue;
    }
    const worker = workers.find(
      (w) => w.id === batch.worker && w.jobId === job.id && w.index === batch.index,
    );
    const retiring = !worker?.online || !!worker.draining || !!worker.quarantined;
    // Heartbeats update updatedAt. Only subtract time since reservation.
    const elapsed = batch.startedAt === undefined ? 0 : Math.max(0, now - batch.startedAt);
    const left = batch.estimateMs - elapsed;
    if (left <= 0) overdueBatches++;
    // Never predict that an overrun has already completed.
    active.push({
      ms: left > 0 ? left : Math.max(1000, Math.ceil(batch.estimateMs / 4)),
      retiring,
    });
  }
  if (!queued.length && !active.length) return;
  queued.sort((a, b) => b - a);
  const pool = workers.map((w) =>
    w.matchingJobs && !w.matchingJobs.includes(job.id) ? { ...w, targets: [] } : w,
  );
  const ready = availableTogether(pool, job.target).selected.length;
  const slots = Math.min(planned, ready + active.length);
  const budget = job.deadline - now - (job.reserveMs ?? 0);
  const predict = (extra: number) => remaining(planned, ready + extra, active, queued);
  const remainingMs = predict(0);
  const spareMs = remainingMs === null ? null : budget - remainingMs;
  const finishAt = remainingMs === null ? null : now + remainingMs;
  const state =
    finishAt === null
      ? "waiting"
      : finishAt > job.deadline
        ? "late"
        : overdueBatches || spareMs! < 0
          ? "at-risk"
          : "on-track";
  let additionalSlots: number | null = spareMs !== null && spareMs >= 0 ? 0 : null;
  for (let extra = 1; additionalSlots === null && extra <= planned - ready; extra++) {
    const estimate = predict(extra);
    if (estimate !== null && estimate <= budget) additionalSlots = extra;
  }
  return {
    state,
    planned,
    slots,
    learned: job.learnedTests ?? 0,
    remainingMs,
    spareMs,
    finishAt,
    additionalSlots,
    overdueBatches,
  };
}
