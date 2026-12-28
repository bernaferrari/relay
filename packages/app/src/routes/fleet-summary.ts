import {
  workerAvailability,
  type FleetIncident,
  type FleetJob,
  type FleetWorker,
  type FleetSnapshot,
} from "@relay/protocol/fleet";

export type FleetView = "runs" | "workers" | "investigations" | "capacity";
export type FleetFilter = "online" | "ready" | "queued" | "open";
export type FleetSelection = { view?: FleetView; item?: string; filter?: FleetFilter };
export type GoToFleet = (view: FleetView, item?: string, filter?: FleetFilter) => void;
export type Tone = "muted" | "good" | "warn" | "bad" | "active";
export type State = { label: string; tone: Tone };
export const jobStates = {
  queued: { label: "Queued", tone: "muted" },
  reserved: { label: "Starting", tone: "active" },
  running: { label: "Running", tone: "active" },
  passed: { label: "Passed", tone: "good" },
  failed: { label: "Failed", tone: "bad" },
  blocked: { label: "Blocked", tone: "warn" },
  expired: { label: "Expired", tone: "warn" },
  cancelled: { label: "Cancelled", tone: "muted" },
} as const;

export const incidentStates = {
  open: { label: "Open", tone: "bad" },
  passing: { label: "Passing", tone: "active" },
  resolved: { label: "Resolved", tone: "good" },
} as const;

const symptoms: Record<string, string> = {
  selector: "Control not found",
  ambiguous: "Multiple controls matched",
  assertion: "Failed assertion",
  setup: "Setup failed",
  cleanup: "Cleanup failed",
  retry: "Inconsistent attempts",
  run: "Runner failure",
  infrastructure: "Worker issue",
  review: "Unexpected result",
  invalid: "Unverified evidence",
  deadline: "Missed deadline",
  unfinished: "Interrupted run",
  pending: "Work never started",
  interrupted: "Interrupted run",
};
export const diagnosis = {
  regression: "Possible regression",
  assertion: "Assertion failure",
  locator: "Control changed",
  setup: "Setup problem",
  infrastructure: "Infrastructure issue",
  cleanup: "Cleanup problem",
  flake: "Possible flake",
  review: "Needs review",
};

export function incidentTitle(incident: FleetIncident) {
  return Object.hasOwn(symptoms, incident.kind)
    ? symptoms[incident.kind]!
    : incident.triage
      ? diagnosis[incident.triage.category]
      : "Unexpected result";
}
const weights = { high: 3, medium: 2, low: 1 };
export function orderIncidents(incidents: FleetIncident[]) {
  const states = { open: 0, passing: 1, resolved: 2 };
  return [...incidents].sort(
    (a, b) =>
      states[a.state] - states[b.state] ||
      weights[b.triage?.priority ?? "medium"] - weights[a.triage?.priority ?? "medium"] ||
      b.affected - a.affected ||
      b.updatedAt - a.updatedAt ||
      a.id.localeCompare(b.id),
  );
}

export function workerState(worker: FleetWorker, all: FleetWorker[]): State & { hint?: string } {
  const availability = workerAvailability(worker, all);
  if (availability.state === "held")
    return {
      label: "On hold",
      tone: "warn",
      hint: "Inspect the desktop and shared devices before releasing this worker.",
    };
  if (availability.state === "draining" || availability.state === "paused")
    return {
      label: worker.jobId ? "Draining" : "Paused",
      tone: "muted",
      hint: worker.jobId
        ? "Finishes its current work before pausing."
        : worker.agent
          ? "The agent can start work once the release is confirmed and the worker is enabled."
          : "Enable this worker and restart its process to accept work.",
    };
  if (availability.state === "offline")
    return {
      label: "Offline",
      tone: "muted",
      hint: worker.agent
        ? "Check the agent and the signed-in desktop session on this Mac."
        : "Check the network and restart the worker in a signed-in desktop session.",
    };
  if (availability.state === "busy") return { label: "Busy", tone: "active" };
  if (availability.state === "mismatch")
    return {
      label: "Build mismatch",
      tone: "warn",
      hint: "Restart the worker with the same project and build as the planned run.",
    };
  if (availability.state === "waiting") {
    return {
      label: "Waiting",
      tone: "warn",
      hint:
        availability.owner +
        " has reserved " +
        availability.resource +
        ". This worker can start once the resource is free.",
    };
  }
  return { label: "Ready", tone: "good" };
}

export const activeJob = (job: FleetJob) => job.status === "queued" || job.status === "running";
export function jobCounts(job: FleetJob) {
  let reported = 0,
    queued = 0,
    blocked = 0;
  for (const s of job.shards) {
    if (s.state === "passed" || s.state === "failed") reported += s.tests;
    if (s.state === "queued") queued += s.tests;
    if (s.state === "blocked") blocked += s.tests;
  }
  return { reported, queued, blocked };
}

export function summarize(data: FleetSnapshot) {
  const { workers, jobs, incidents } = data;
  const ready = workers.filter((w) => workerState(w, workers).label === "Ready").length;
  const held = workers.filter((w) => w.quarantined);
  const running = jobs.filter(activeJob);
  const queued = running.reduce((n, j) => n + jobCounts(j).queued, 0);
  const open = incidents.filter((i) => i.state === "open").length;
  return { ready, held, running, queued, open, online: workers.filter((w) => w.online).length };
}

export const formatCount = (n: number) => n.toLocaleString("en-US");
export const plural = (n: number, word: string) =>
  formatCount(n) + " " + word + (n === 1 ? "" : word === "batch" ? "es" : "s");
export function timeAgo(now: number, time: number | null) {
  if (time === null) return "No check-in yet";
  const seconds = Math.max(0, Math.floor((now - time) / 1000));
  if (seconds < 10) return "Just now";
  if (seconds < 60) return seconds + "s ago";
  if (seconds < 3600) return Math.floor(seconds / 60) + "m ago";
  if (seconds < 86400) return Math.floor(seconds / 3600) + "h ago";
  return Math.floor(seconds / 86400) + "d ago";
}
export const stamp = (time: number) =>
  new Date(time).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  }) + " UTC";

export const parseFleetSelection = (raw: Record<string, unknown>): FleetSelection => ({
  filter:
    raw.view === "workers" && (raw.filter === "ready" || raw.filter === "online")
      ? raw.filter
      : raw.view === "investigations" && raw.filter === "open"
        ? "open"
        : raw.view === "runs" && raw.filter === "queued"
          ? "queued"
          : undefined,
  view:
    raw.view === "workers" ||
    raw.view === "investigations" ||
    raw.view === "runs" ||
    raw.view === "capacity"
      ? raw.view
      : undefined,
  item:
    typeof raw.item === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(raw.item)
      ? raw.item
      : undefined,
});
export function canRerun(job: FleetJob, snapshot: FleetSnapshot) {
  return (
    !activeJob(job) &&
    !job.rerunJobId &&
    !job.rerunBlocked &&
    job.prunedAt === undefined &&
    !snapshot.workers.some((w) => w.jobId === job.id && w.quarantined)
  );
}

// A result can name the number of passing tests only when every completed
// batch has a verified breakdown. Legacy snapshots keep their batch labels.
export function testProgress(job: FleetJob) {
  const totals: Partial<Record<FleetJob["shards"][number]["state"], number>> = {};
  const known = job.shards.every((s) => s.state !== "failed" || s.passedTests !== undefined);
  for (const batch of job.shards) {
    const passed = known && batch.state === "failed" ? (batch.passedTests ?? 0) : 0;
    totals.passed = (totals.passed ?? 0) + passed;
    totals[batch.state] = (totals[batch.state] ?? 0) + (known ? batch.tests - passed : 1);
  }
  return (
    ["passed", "running", "reserved", "queued", "failed", "blocked", "cancelled"] as const
  ).flatMap((key) => {
    const n = totals[key];
    if (!n) return [];
    const state = jobStates[key];
    const label = state.label.toLowerCase();
    const result = key === "failed" ? (n === 1 ? "needs review" : "need review") : label;
    return [
      {
        key,
        weight: n,
        tone: state.tone,
        label: known ? formatCount(n) + " " + result : plural(n, "batch") + " " + label,
      },
    ];
  });
}

export function runTitle(job: FleetJob) {
  if (!job.rerunOf) return job.id;
  // Generated IDs are available in run details, the URL and search.
  const source = job.rerunOf.replace(/^rerun-([a-f0-9]{8})-[a-f0-9-]{27}$/, "$1");
  return "Rerun of " + source;
}
