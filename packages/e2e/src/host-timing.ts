import { fingerprint, rehearsalTarget, runnerVersion, type FleetPlan } from "./fleet-plan.js";
import { indexedChecks } from "./host-inspection.js";
import type { HostCall } from "./host-http.js";
import { status, type Job } from "./host-job.js";
import { ensureHost, hostName, isHash } from "./host-model.js";
import type { HostTransaction } from "./host-storage.js";

// A bounded rolling window for each schedule. Hashes are the same as in
// JUnit. Never return the inventory, worker identity, project path or report.
const depth = 5;
const day = 86_400_000;
type Sample = { id: string; digest: string; runner: string };
type Request = { name: string; target: string; projectDigest: string };
type Profile = { cases: [string, number][]; overheadMs: number };
const key = (name: string, target: string) => "timing:" + fingerprint([name, target]);
const load = async (tx: HostTransaction, id: string): Promise<Sample[]> =>
  JSON.parse((await tx.get(id)) ?? "[]");

// Store only references to completed scheduled runs. The verified checks
// index owns the observations. No report reads or timing work on worker polls.
export async function recordTiming(tx: HostTransaction, job: Job, plan: FleetPlan) {
  if (!job.schedule || job.target === rehearsalTarget) return;
  const state = status(job);
  if ((state !== "passed" && state !== "failed") || !job.shards.some((s) => s.state === "passed"))
    return;
  const id = key(job.schedule.name, job.target);
  const prior = await load(tx, id);
  const observation: Sample = { id: job.id, digest: job.digest, runner: plan.runner };
  await tx.put(id, JSON.stringify([observation, ...prior].slice(0, depth)));
}

async function observe(
  tx: HostTransaction,
  job: Job,
  history: Map<string, number[]>,
  overhead: number[],
) {
  const batches = new Map<number, [string, number][]>();
  for (const [hash, entry] of await indexedChecks(tx, job.id)) {
    if (
      entry?.passed !== true ||
      !Number.isSafeInteger(entry.durationMs) ||
      entry.durationMs < 0 ||
      entry.durationMs > day
    )
      continue;
    const entries = batches.get(entry.index) ?? [];
    entries.push([hash, Math.max(1, entry.durationMs)]);
    batches.set(entry.index, entries);
  }
  for (const shard of job.shards) {
    const receipt = shard.receipt;
    const values = batches.get(shard.index);
    if (
      shard.state !== "passed" ||
      !values ||
      !receipt ||
      receipt.planDigest !== job.digest ||
      receipt.exitCode !== 0 ||
      receipt.finishedAt > job.deadline ||
      values.length !== shard.tests
    )
      continue;
    const measured = values.reduce((a, [, ms]) => a + ms, 0);
    // Include discovery, setup and delivery in the reserve for each batch.
    const elapsed = Math.max(
      receipt.finishedAt - receipt.startedAt,
      shard.updatedAt - (shard.startedAt ?? shard.updatedAt),
    );
    overhead.push(Math.max(0, Math.min(day, elapsed - measured)));
    for (const [id, ms] of values) {
      const samples = history.get(id) ?? [];
      if (!samples.length && history.size >= 10000) continue;
      samples.push(ms);
      history.set(id, samples);
    }
  }
}

function p75(values: number[]) {
  return values.sort((a, b) => a - b)[Math.ceil(values.length * 0.75) - 1] ?? 0;
}

// Resolve the source at read time: a duplicate execution may have invalidated
// an earlier run after it was sealed. A restore also starts a new epoch.
export async function timingProfile(
  tx: HostTransaction,
  input: Request,
  epoch?: string,
): Promise<Profile> {
  const { name, target, projectDigest } = input;
  ensureHost(
    hostName(name) &&
      typeof target === "string" &&
      /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(target) &&
      isHash(projectDigest),
  );
  const history = new Map<string, number[]>();
  const overhead: number[] = [];
  for (const row of await load(tx, key(name, target))) {
    const raw = await tx.get("job:" + row.id);
    if (!raw) continue;
    const job: Job = JSON.parse(raw);
    if (
      row.runner !== runnerVersion ||
      job.id !== row.id ||
      job.digest !== row.digest ||
      job.epoch !== epoch ||
      job.projectDigest !== projectDigest ||
      job.target !== target ||
      job.schedule?.name !== name ||
      (job.status !== "passed" && job.status !== "failed")
    )
      continue;
    await observe(tx, job, history, overhead);
  }
  return {
    cases: Array.from(history, ([id, values]) => [id, p75(values)]),
    overheadMs: p75(overhead),
  };
}

export async function readTimings(call: HostCall, input: Request, signal?: AbortSignal) {
  const profile = await call<Profile>({ action: "timing", ...input }, signal);
  ensureHost(
    profile &&
      Array.isArray(profile.cases) &&
      profile.cases.length <= 10000 &&
      Number.isSafeInteger(profile.overheadMs) &&
      profile.overheadMs >= 0 &&
      profile.overheadMs <= day &&
      profile.cases.every(
        (pair) =>
          Array.isArray(pair) &&
          pair.length === 2 &&
          isHash(pair[0]) &&
          Number.isSafeInteger(pair[1]) &&
          pair[1] > 0 &&
          pair[1] <= day,
      ) &&
      new Set(profile.cases.map((pair) => pair[0])).size === profile.cases.length,
    "Invalid scheduling history from the coordinator.",
  );
  return { byHash: new Map(profile.cases), overheadMs: profile.overheadMs };
}
