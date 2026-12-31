import { readdir, readFile, lstat } from "node:fs/promises";
import { join } from "node:path";
import { investigateFleet } from "./fleet-investigate.js";
import { fingerprint, forecast, rehearsalTarget } from "./fleet-plan.js";
import { readPlan, type FleetPart } from "./fleet-report.js";
import { readDispatch } from "./fleet-dispatch.js";
import { scheduledMismatch } from "./scheduled-plan.js";
import { readSuite, utcStart, validTick, windowName } from "./suite.js";

type RunSource = { pool: string } | { run: string; previous?: string };
export type MonitorSource = RunSource | { pool: string; suite: string };

// Follow only directories created by the UTC cycle. Never follow paths supplied by a client.
async function windows(pool: string, expected?: string) {
  const dirs = (await readdir(pool, { withFileTypes: true }))
    .filter((d) => d.isDirectory() && /^\d{4}-\d\d-\d\dT\d\d-\d\dZ$/.test(d.name))
    .map((d) => join(pool, d.name))
    .sort()
    .reverse();
  const index = expected ? dirs.indexOf(join(pool, expected)) : 0;
  return { run: dirs[index], previous: dirs[index + 1] };
}

function reviewCount(parts: FleetPart[]) {
  return parts.reduce((count, part) => {
    if (!("tests" in part)) return count;
    return (
      count +
      (part.late || part.infrastructure
        ? part.tests.length
        : part.tests.filter((t) => !t.clean).length)
    );
  }, 0);
}

async function lastSeen(run: string, slot: number, now: number) {
  try {
    const path = join(run, "slot-" + slot, "worker.json");
    if (!(await lstat(path)).isFile()) return "stale";
    const { seenAt } = JSON.parse(await readFile(path, "utf8"));
    return Number.isSafeInteger(seenAt) && Math.abs(now - seenAt) < 20000 ? "active" : "stale";
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "offline" : "stale";
  }
}

/** Read-only. No project loading, repair, worker action, or writes to a run.
 * Keep raw titles, filenames, session data and failures off the monitor. */
export async function readMonitor(source: RunSource, now = Date.now()) {
  const { run, previous } = "pool" in source ? await windows(source.pool) : source;
  if (!run) return null;
  return inspectMonitor(run, previous, "pool" in source, now, await readPlan(run));
}

/** A schedule can miss a window entirely. Never promote a historical green
 * result to a live verdict while waiting for this window's plan. */
export async function monitorSnapshot(source: MonitorSource, now = Date.now()) {
  if (!("suite" in source)) return readMonitor(source, now);
  const suite = await readSuite(source.suite);
  const expectedAt = utcStart(suite, now);
  const window = windowName(expectedAt);
  const { run, previous } = await windows(source.pool, window);
  const pending = {
    observedAt: now,
    expectedAt,
    state: validTick(expectedAt, now) ? ("starting" as const) : ("missing" as const),
  };
  const decision = await readDispatch(source.pool, expectedAt);
  if (!decision) return pending;
  if ("failed" in decision) return { ...pending, state: "blocked" as const };
  if (!run) return pending;
  const plan = await readPlan(run).catch((error) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  });
  if (!plan) return pending;
  const mismatch = { ...pending, state: "mismatch" as const };
  if (plan.createdAt > now || scheduledMismatch(plan, suite, expectedAt, decision.digest))
    return mismatch;
  const data = await inspectMonitor(run, previous, true, now, plan);
  const after = await readDispatch(source.pool, expectedAt);
  if (!after || !("digest" in after) || after.digest !== decision.digest) return mismatch;
  return data;
}

async function inspectMonitor(
  run: string,
  previous: string | undefined,
  pool: boolean,
  now: number,
  plan: Awaited<ReturnType<typeof readPlan>>,
) {
  const parts: FleetPart[] = [];
  let noBaseline = false;
  const collect = (baseline?: string) =>
    investigateFleet(run, baseline, (part) => parts.push(part));
  const report = await collect(previous).catch((error) => {
    if (!previous || !pool) throw error;
    parts.length = 0;
    noBaseline = true;
    return collect();
  });
  if (fingerprint(plan) !== fingerprint(await readPlan(run)))
    throw Error("Plan changed during inspection");
  const slots = await Promise.all(
    Array.from({ length: plan.machines }, async (_, i) => {
      const slot = i + 1;
      const own = parts.filter((p) =>
        plan.version === 2 ? plan.assignment[p.index - 1] === slot : "slot" in p && p.slot === slot,
      );
      const active = own.filter((p) => p.status === "unfinished");
      const completed = own.flatMap((p) => ("tests" in p ? p.tests : []));
      const presence = await lastSeen(run, slot, now);
      const missing =
        plan.version === 2 && own.some((p) => p.status === "pending" || p.status === "invalid");
      const state =
        active.length && (now >= plan.deadline || presence !== "active")
          ? "interrupted"
          : presence === "active"
            ? "online"
            : presence === "stale"
              ? "stale"
              : missing
                ? "missing"
                : completed.length
                  ? "finished"
                  : "idle";
      return {
        slot,
        state,
        completed: completed.length,
        unclean: reviewCount(own),
        working: active.map((p) => p.index),
      };
    }),
  );
  const complete = parts.filter((p) => "tests" in p);
  const rehearsal = plan.target === rehearsalTarget;
  const timing = rehearsal ? [] : complete.filter((p) => p.status === "passed");
  const durations = timing.flatMap((p) => p.tests.map((t) => t.durationMs)).sort((a, b) => a - b);
  const active = parts.filter((p) => p.status === "unfinished");
  const interrupted = new Set(
    active
      .filter((p) => !slots.some((s) => s.state === "online" && s.working.includes(p.index)))
      .map((p) => p.index),
  );
  const unresolved = interrupted.size > 0;
  const overdue = now >= plan.deadline;
  const hasPending = parts.some((p) => p.status === "pending");
  const findings = report.groups.filter((group) => {
    if (group.kind === "pending")
      return (
        plan.version === 2 ||
        overdue ||
        (hasPending && slots.every((s) => s.state !== "online") && complete.length > 0)
      );
    if (group.kind === "unfinished") return unresolved;
    return true;
  });
  const state =
    report.status !== "incomplete"
      ? report.status
      : overdue || unresolved || parts.some((p) => p.status === "invalid")
        ? "incomplete"
        : slots.some((s) => s.state === "online")
          ? "running"
          : plan.version === 1 && hasPending && !complete.length && !active.length
            ? "waiting"
            : "incomplete";
  const finished = ["passed", "failed"].includes(state);
  const elapsedMs = Math.max(
    0,
    (finished ? Math.max(...complete.map((p) => p.finishedAt)) : now) - plan.createdAt,
  );
  const mean = durations.reduce((a, b) => a + b, 0) / durations.length;
  const overhead = timing.reduce(
    (s, p) => s + Math.max(0, p.elapsedMs - p.tests.reduce((a, t) => a + t.durationMs, 0)),
    0,
  );
  return {
    observedAt: now,
    createdAt: plan.createdAt,
    deadline: plan.deadline,
    elapsedMs,
    build: plan.artifactDigest.slice(0, 12),
    portable: plan.version === 2,
    rehearsal,
    state,
    noBaseline,
    planned: forecast(plan),
    slots,
    completed: report.completedCases,
    unclean: reviewCount(complete),
    done: complete.length,
    queued: parts.filter((p) => p.status === "pending").length,
    inProgress: active.length,
    invalid: parts.filter((p) => p.status === "invalid").length,
    sample: durations.length
      ? {
          size: durations.length,
          meanMs: Math.ceil(mean),
          p95Ms: Math.ceil(durations[Math.ceil(durations.length * 0.95) - 1]),
          overheadMs: Math.ceil(overhead / timing.length),
        }
      : null,
    findings: findings.map((g) => {
      const cases =
        g.kind === "unfinished" ? g.cases.filter((c) => interrupted.has(c.shard)) : g.cases;
      return {
        kind: g.kind,
        action: g.action,
        count: cases.length,
        shards: [...new Set(cases.map((c) => c.shard))],
        history: cases.filter((c) => c.history === "recurring").length,
        line: cases[0]?.line ?? null,
        step: cases[0]?.step ?? null,
        exampleId: cases[0]?.id,
      };
    }),
  };
}
export type MonitorData = Awaited<ReturnType<typeof monitorSnapshot>>;

// Single-poll result for a local watchdog, cron job or CI check. Scheduled
// callers must supply the suite so a previous success cannot mask a missed tick.
export function monitorExitCode(data: MonitorData): 0 | 1 | 2 | 3 {
  if (!data) return 3;
  switch (data.state) {
    case "passed":
      return "unclean" in data && data.unclean === 0 && !data.rehearsal ? 0 : 3;
    case "starting":
    case "running":
    case "waiting":
      return 2;
    case "failed":
      return "findings" in data &&
        data.findings.some((f) => ["assertion", "selector", "ambiguous", "review"].includes(f.kind))
        ? 1
        : 3;
    default:
      return 3;
  }
}
