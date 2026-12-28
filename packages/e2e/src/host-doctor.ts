import {
  projectRun,
  fleetCapacity,
  fleetSnapshotSchema,
  workerAvailability,
} from "@relay/protocol";
import type { Suite } from "@relay/protocol/desktop-suite";
import { ensureHost } from "./host-model.js";
import type { HostCall } from "./host-http.js";

// Snapshot only. Never poll as a worker or reserve shared hardware for a probe.
export async function checkFleet(call: HostCall, suite: Suite, machines: number) {
  ensureHost(
    Number.isInteger(machines) && machines >= 1 && machines <= 128,
    "Choose 1 to 128 planned machines.",
  );
  const { access, ...snapshot } = await call<{ access?: unknown }>({ action: "status" });
  const parsed = fleetSnapshotSchema.safeParse(snapshot);
  ensureHost(
    parsed.success && (access === "viewer" || access === "operator"),
    "Unexpected coordinator status. Check your deployment version.",
  );
  const { workers, now, jobs } = parsed.data;
  ensureHost(
    new Set(workers.map((w) => w.id)).size === workers.length,
    "Coordinator returned duplicate worker IDs.",
  );
  const model = fleetCapacity(workers, suite, machines);
  const shared = new Set(model.shared);
  const unavailable = workers
    .filter((w) => w.targets.includes(suite.target) && !model.selected.includes(w.id))
    .map((w) => {
      const availability = workerAvailability(w, workers);
      return availability.state === "ready"
        ? { worker: w.id, state: "shared", resources: w.resources?.filter((r) => shared.has(r)) }
        : { worker: w.id, ...availability };
    });
  const queued = jobs
    .filter((j) => j.target === suite.target && (j.status === "running" || j.status === "queued"))
    .flatMap((j) => j.shards)
    .reduce((n, s) => (s.state === "queued" ? n + s.tests : n), 0);
  return {
    mode: "estimate",
    access,
    checkedAt: new Date(now).toISOString(),
    target: suite.target,
    tests: suite.minimumTests,
    windowMinutes: suite.periodMinutes,
    plannedMachines: machines,
    eligible: model.eligible,
    ready: model.ready,
    compatible: model.selected,
    slots: model.slots,
    shared: model.shared,
    unavailable,
    queuedTests: queued,
    activeRuns: jobs
      .filter((job) => job.target === suite.target)
      .flatMap((job) => {
        const prediction = projectRun(job, workers, now);
        return prediction
          ? [{ jobId: job.id, deadline: new Date(job.deadline).toISOString(), ...prediction }]
          : [];
      }),
    batches: model.current?.shards,
    estimateSeconds: model.current?.needed,
    spareSeconds: model.current?.spare,
    fits: model.current?.fits === true,
    fitsWithOneOffline: model.oneOffline?.fits === true,
    assumptions:
      "Minimum test count, equal durations, independent tests and no competing work. Project and build are checked at dispatch.",
  };
}
