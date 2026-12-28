import type { FleetWorker } from "./e2e-fleet.js";
import { capacity, type Suite } from "./desktop-suite.js";

export function workerAvailability(worker: FleetWorker, workers: FleetWorker[]) {
  if (worker.quarantined) return { state: "held" } as const;
  if (worker.draining) return { state: worker.jobId ? "draining" : "paused" } as const;
  if (!worker.online) return { state: "offline" } as const;
  if (worker.jobId) return { state: "busy" } as const;
  if (worker.mismatch) return { state: "mismatch" } as const;
  if (worker.resources?.length) {
    for (const other of workers) {
      if (other.id === worker.id || !(other.jobId || other.quarantined)) continue;
      const resource = other.resources?.find((r) => worker.resources?.includes(r));
      if (resource) return { state: "waiting", owner: other.id, resource } as const;
    }
  }
  return { state: "ready" } as const;
}

// Provide a feasible set, not an optimistic count of every idle computer.
// Prefer workers with fewer conflicts so one Mac reserving two different
// phones does not crowd out a pair that can use those phones independently.
export function availableTogether(workers: FleetWorker[], target?: string) {
  const pool = target ? workers.filter((w) => w.targets.includes(target)) : workers;
  const ready = pool.filter((w) => workerAvailability(w, workers).state === "ready");
  const users = new Map<string, string[]>();
  for (const worker of ready) {
    for (const name of worker.resources ?? []) {
      const others = users.get(name) ?? [];
      others.push(worker.id);
      users.set(name, others);
    }
  }
  const conflicts = ready.map((worker) => ({
    worker,
    rivals: new Set(worker.resources?.flatMap((name) => users.get(name) ?? [])),
  }));
  conflicts.sort(
    (a, b) =>
      a.rivals.size - b.rivals.size ||
      (a.worker.id < b.worker.id ? -1 : a.worker.id === b.worker.id ? 0 : 1),
  );
  const busy = new Set<string>();
  const selected: string[] = [];
  const shared = new Set<string>();
  for (const { worker } of conflicts) {
    const blocked = worker.resources?.filter((r) => busy.has(r));
    if (blocked?.length) {
      for (const r of blocked) shared.add(r);
      continue;
    }
    selected.push(worker.id);
    for (const r of worker.resources ?? []) busy.add(r);
  }
  return { eligible: pool.length, ready: ready.length, selected, shared: [...shared].sort() };
}

// The planned number of machines fixes the partition. Losing hardware
// before dispatch reduces parallelism without changing the batch count.
export function fleetCapacity(workers: FleetWorker[], suite: Suite, machines: number) {
  const available = availableTogether(workers, suite.target);
  const slots = Math.min(machines, available.selected.length);
  function withSlots(count: number) {
    return capacity(
      suite.minimumTests,
      suite.estimateSeconds,
      machines,
      suite.periodMinutes,
      suite.batch,
      suite.overheadSeconds,
      suite.reserveMinutes,
      machines - count,
    );
  }
  return {
    ...available,
    slots,
    current: withSlots(slots),
    oneOffline: withSlots(Math.max(0, slots - 1)),
  };
}
