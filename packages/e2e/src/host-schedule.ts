import { setTimeout as sleep } from "node:timers/promises";
import type { HostCall } from "./host-http.js";
import { ensureHost, hostName, HostError, type HostJob, type HostSnapshot } from "./host-model.js";
import { utcStart, validTick, windowName, type Suite } from "./suite.js";

export function windowId(name: string, start: number) {
  const id = name + "-" + windowName(start);
  ensureHost(hostName(name) && hostName(id), "Choose a short public suite name.");
  return id;
}

export async function scheduledJob(call: HostCall, name: string, suite: Suite, start: number) {
  const jobId = windowId(name, start);
  let snapshot: HostSnapshot;
  try {
    snapshot = await call<HostSnapshot>({ action: "status", jobId });
  } catch (error) {
    if (error instanceof HostError && error.status === 404) return;
    throw error;
  }
  const job = snapshot.jobs[0];
  ensureHost(
    job?.id === jobId &&
      job.schedule?.start === start &&
      job.schedule.name === name &&
      job.target === suite.target &&
      job.deadline === start + suite.periodMinutes * 60000 &&
      job.tests >= suite.minimumTests &&
      (!suite.selectionDigest || job.selectionDigest === suite.selectionDigest),
    "The run ID belongs to another schedule or test selection.",
    409,
  );
  return job;
}

// Inspect completed windows only. A newer green result never hides a gap.
export async function auditWindows(call: HostCall, name: string, suite: Suite, count: number) {
  ensureHost(
    Number.isSafeInteger(count) && count >= 1 && count <= 56,
    "Audit 1–56 closed windows.",
  );
  const { now } = await call<HostSnapshot>({ action: "status" });
  const current = utcStart(suite, now);
  const windows = [];
  for (let offset = 1; offset <= count; offset++) {
    const start = current - offset * suite.periodMinutes * 60000;
    const job = await scheduledJob(call, name, suite, start);
    windows.push({
      jobId: windowId(name, start),
      status: job?.status ?? "missing",
      tests: job?.tests ?? 0,
      prunedAt: job?.prunedAt,
    });
  }
  return { healthy: windows.every((w) => w.status === "passed"), windows };
}

export async function waitForHost(call: HostCall, jobId: string, signal?: AbortSignal) {
  for (;;) {
    const { jobs } = await call<HostSnapshot>({ action: "status", jobId }, signal);
    const job = jobs[0];
    ensureHost(job?.id === jobId, "Unknown fleet run.");
    if (job.status !== "running" && job.status !== "queued") return job;
    await sleep(2500, undefined, { signal });
  }
}

// Recompute UTC on wake. Never catch up missed work or launch a delayed
// second copy. The durable server window is authoritative across planners.
export async function runSchedule(options: {
  name: string;
  suite: Suite;
  call: HostCall;
  plan: (start: number) => Promise<HostJob>;
  emit: (event: object) => void;
  signal: AbortSignal;
  clock?: () => number;
  pause?: (ms: number) => Promise<void>;
}) {
  const { name, suite, call, signal, plan, emit } = options;
  const clock = options.clock ?? Date.now;
  const pause = options.pause ?? ((ms: number) => sleep(ms, undefined, { signal }));
  let last: number | undefined;
  while (!signal.aborted) {
    const now = clock(),
      start = utcStart(suite, now);
    const next = start + suite.periodMinutes * 60000;
    if (start !== last) {
      last = start;
      const jobId = windowId(name, start);
      if (validTick(start, now)) {
        const existing = await scheduledJob(call, name, suite, start);
        if (signal.aborted) break;
        if (existing) emit({ jobId, state: "already-submitted", status: existing.status });
        else if (validTick(start, clock())) {
          try {
            const job = await plan(start);
            emit({ jobId, state: "submitted", status: job.status });
          } catch (error) {
            // A competing planner or a lost submission response can leave
            // exactly one valid job. Never retry the submission blindly.
            if (
              !(error instanceof HostError) ||
              ![409, 503].includes(error.status) ||
              !(await scheduledJob(call, name, suite, start))
            )
              throw error;
            emit({ jobId, state: "already-submitted" });
          }
        }
      }
      emit({ state: "waiting", next: new Date(next).toISOString() });
    }
    if (!signal.aborted) await pause(Math.max(1, Math.min(30000, next - clock())));
  }
}
