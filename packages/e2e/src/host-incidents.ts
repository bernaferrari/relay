import type { FleetIncident as HostIncident } from "@relay/protocol";
import type { Report } from "e2e";
import { diagnose } from "./fleet-investigate.js";
import { fingerprint, sha, type FleetPlan } from "./fleet-plan.js";
import type { inspect } from "./fleet-report.js";
import { ensureHost, hostName, isHash, type HostJob } from "./host-model.js";
import type { HostTransaction } from "./host-storage.js";
import { triage, type HostTriage, type Signals } from "./host-triage.js";

export type { HostIncident };

type Verdict = ReturnType<typeof inspect>;
type Results = Readonly<Report["run"]["results"]>;
type Failure = {
  kind: string;
  cases: string[];
  evidence?: HostTriage["evidence"];
  mixed?: boolean;
};
type Pending = Record<string, Failure>;
type Entry = {
  incident: HostIncident;
  cases: string[];
  build: string;
  observed: number;
  signals?: Signals;
};
type Bucket = Record<string, Entry>;
type Baseline = { jobId: string; observed: number; build: string; cases: string[] };
const recent = "incident:recent";
const journal = (jobId: string) => "incident:job:" + jobId;
const staging = (jobId: string) => "incident:pending:" + jobId;
const baselines = (scope: string) => "incident:clean:" + scope;
const prefix = (scope: string) => "incident:bucket:" + scope + ":";
const bucket = (scope: string, id: string) => prefix(scope) + id[0];

async function read<T>(tx: HostTransaction, key: string, fallback: T): Promise<T> {
  const raw = await tx.get(key);
  return raw === undefined ? fallback : JSON.parse(raw);
}

function pointer(job: HostJob, shard: number): HostTriage["evidence"] {
  const worker = job.shards[shard - 1]?.worker;
  return { jobId: job.id, shard, ...(hostName(worker) && { worker }) };
}

type Diagnosis = ReturnType<typeof diagnose>;

// Use a representative from the lowest affected shard regardless of the
// arrival order. Its public case hash matches the name in the JUnit export.
function add(
  groups: Pending,
  scope: string,
  reason: Diagnosis | { kind: string },
  id: string,
  evidence: HostTriage["evidence"],
) {
  const key = fingerprint([scope, reason.kind, "key" in reason ? reason.key : null]);
  const group = (groups[key] ??= { kind: reason.kind, cases: [] });
  group.cases.push(sha(id));
  if (group.evidence && group.evidence.shard <= evidence.shard) return;
  group.evidence = { ...evidence };
  if ("key" in reason) {
    if (reason.kind !== "setup") group.evidence.caseHash = fingerprint(id);
    if (reason.mixed) group.mixed = true;
    if (reason.step) group.evidence.step = reason.step;
    if (reason.line) group.evidence.line = reason.line;
  }
}

// Persist only diagnosis classes and one-way identifiers. Labels, filenames,
// errors, values, locators, titles and upstream case IDs stay out of this index.
function groupFailures(
  scope: string,
  job: HostJob,
  verdict: Verdict,
  selected: Results,
  groups: Pending,
) {
  const results = new Map(
    selected.filter((result) => result.kind === "test").map((result) => [result.id, result]),
  );
  const setup = selected.find(
    (r) =>
      r.kind === "setup" &&
      (r.status !== "passed" ||
        r.attempts.length !== 1 ||
        r.attempts[0]?.status !== "passed" ||
        r.attempts[0]?.cleanup !== "complete" ||
        r.attempts[0]?.secondaryErrors.length),
  );
  const blocked = setup && diagnose(setup);
  const evidence = pointer(job, verdict.index);
  for (const test of verdict.tests) {
    const result = results.get(test.id);
    const diagnosis = !test.clean && result ? diagnose(result) : undefined;
    // A runner error invalidates the whole shard. Never promote a coincident
    // assertion to a suspected product regression without a sound execution.
    let reason;
    if (verdict.late) reason = { kind: "deadline" };
    else if (blocked) reason = blocked;
    else if (diagnosis?.kind === "cleanup") reason = diagnosis;
    else if (verdict.infrastructure) reason = { kind: "run" };
    else if (diagnosis) reason = diagnosis;
    else if (!test.clean) reason = { kind: "review" };
    else continue;
    add(groups, scope, reason, test.id, evidence);
  }
}

export async function listIncidents(tx: HostTransaction): Promise<HostIncident[]> {
  return read<HostIncident[]>(tx, recent, []);
}

function rank(item: HostIncident) {
  if (item.state === "resolved") return 3;
  if (item.state === "passing") return 2;
  return item.triage?.priority === "high" ? 0 : 1;
}

async function publish(tx: HostTransaction, changed: HostIncident[]) {
  if (!changed.length) return;
  const ids = new Set(changed.map((item) => item.id));
  const previous = await listIncidents(tx);
  const rows = [...changed, ...previous.filter((item) => !ids.has(item.id))];
  rows.sort((a, b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
  await tx.put(recent, JSON.stringify(rows.slice(0, 100)));
}

function refresh(entry: Entry) {
  const { incident, signals } = entry;
  if (!signals) return; // Legacy records have no reliable failure pointer.
  incident.triage = triage(incident, signals);
  // Legacy viewers describe this flag specifically as a same-build recovery.
  incident.possibleFlake = !!signals.recoveredOnSameBuild && incident.triage.category === "flake";
}

function recordFailure(
  id: string,
  job: HostJob,
  plan: FleetPlan,
  group: Failure,
  now: number,
  clean: (Baseline & { selected: Set<string> })[],
  prior?: Entry,
): Entry {
  const previous = prior?.incident;
  const cases = [...new Set([...(prior?.cases ?? []), ...group.cases])];
  const partial = job.status === "blocked" || job.status === "expired";
  const comparison =
    !partial &&
    clean.find(
      (baseline) =>
        baseline.observed < job.createdAt && group.cases.every((c) => baseline.selected.has(c)),
    );
  const incident: HostIncident = {
    id,
    kind: group.kind,
    target: plan.target,
    state: "open",
    firstJob: previous?.firstJob ?? job.id,
    lastJob: job.id,
    occurrences: (previous?.occurrences ?? 0) + 1,
    affected: cases.length,
    ...(previous?.owner && { owner: previous.owner }),
    possibleFlake: false,
    updatedAt: now,
  };
  const entry: Entry = { incident, cases, build: plan.artifactDigest, observed: job.createdAt };
  if (group.evidence) {
    entry.signals = {
      evidence: group.evidence,
      affected: new Set(group.cases).size,
      recurrences:
        (prior?.signals?.recurrences ?? 0) + (previous && previous.state !== "open" ? 1 : 0),
      ...(partial && { partial: true }),
      ...(group.mixed && { mixed: true }),
      ...(comparison && {
        baseline: { jobId: comparison.jobId, sameBuild: comparison.build === plan.artifactDigest },
      }),
    };
    refresh(entry);
  }
  return entry;
}

// At most 16 partitions per project and target, even for 10,000 distinct
// failures. Never issue a query per test or scan historical report blobs.
async function finalize(
  tx: HostTransaction,
  scope: string,
  job: HostJob,
  plan: FleetPlan,
  groups: Pending,
) {
  const now = await tx.now();
  const passing = job.status === "passed";
  const changed: HostIncident[] = [];
  const history = await read<Baseline[]>(tx, baselines(scope), []);
  const selected = passing ? new Set(plan.shards.flatMap((s) => s.ids.map(sha))) : undefined;
  if (selected) {
    // Retain only bounded clean coverage. A narrower run must never be used
    // to infer that every test affected by a later failure previously passed.
    const clean = {
      jobId: job.id,
      observed: job.createdAt,
      build: plan.artifactDigest,
      cases: [...selected],
    };
    const rows = [clean, ...history.filter((x) => x.jobId !== job.id)];
    rows.sort((a, b) => b.observed - a.observed);
    await tx.put(baselines(scope), JSON.stringify(rows.slice(0, 4)));
  }
  const clean = selected ? [] : history.map((b) => ({ ...b, selected: new Set(b.cases) }));
  const keys = selected
    ? await tx.keys(prefix(scope))
    : new Set(Object.keys(groups).map((id) => bucket(scope, id)));
  for (const key of keys) {
    const rows = await read<Bucket>(tx, key, {});
    let dirty = false;
    if (selected) {
      for (const entry of Object.values(rows)) {
        const item = entry.incident;
        if (job.createdAt <= entry.observed || !entry.cases.every((id) => selected.has(id)))
          continue;
        entry.observed = job.createdAt;
        dirty = true;
        if (item.state !== "open") continue;
        item.state = "passing";
        item.lastJob = job.id;
        item.possibleFlake = entry.build === plan.artifactDigest;
        if (entry.signals) entry.signals.recoveredOnSameBuild = item.possibleFlake;
        item.updatedAt = now;
        refresh(entry);
        changed.push(item);
      }
    } else {
      for (const [id, group] of Object.entries(groups)) {
        if (bucket(scope, id) !== key) continue;
        const prior = rows[id];
        if (prior && (job.createdAt < prior.observed || prior.incident.lastJob === job.id))
          continue;
        rows[id] = recordFailure(id, job, plan, group, now, clean, prior);
        changed.push(rows[id].incident);
        dirty = true;
      }
    }
    if (dirty) await tx.put(key, JSON.stringify(rows));
  }
  if (passing || changed.length) await tx.put(journal(job.id), scope);
  await publish(tx, changed);
}

// Terminal interruptions are distinct from assertion failures. A held launch
// might have caused side effects even though a report is missing. A cancelled
// run or restored snapshot must never create a recovery or a product diagnosis.
export async function recordInterrupted(tx: HostTransaction, job: HostJob, plan: FleetPlan) {
  if (job.status !== "blocked" && job.status !== "expired") return;
  const scope = fingerprint([plan.projectDigest, plan.target]);
  const pending = staging(job.id);
  const groups = await read<Pending>(tx, pending, {});
  for (const shard of job.shards) {
    if (shard.state !== "blocked" && !(job.status === "expired" && shard.state === "cancelled"))
      continue;
    const kind = shard.state === "blocked" ? "unfinished" : "deadline";
    const evidence = pointer(job, shard.index);
    for (const id of plan.shards[shard.index - 1].ids) add(groups, scope, { kind }, id, evidence);
  }
  await tx.remove(pending);
  if (Object.keys(groups).length) await finalize(tx, scope, job, plan, groups);
}

// Stage failures until the entire job finishes, so a multi-shard symptom
// counts once. Only fully verified clean runs can establish recovery.
export async function recordShard(
  tx: HostTransaction,
  job: HostJob,
  plan: FleetPlan,
  verdict: Verdict,
  selected: Results,
): Promise<void> {
  const scope = fingerprint([plan.projectDigest, plan.target]);
  const pending = staging(job.id);
  const terminal = job.status === "failed" || job.status === "passed";
  if (!terminal && verdict.status === "passed" && job.status !== "blocked") return;
  const groups = await read<Pending>(tx, pending, {});
  if (verdict.status === "failed") groupFailures(scope, job, verdict, selected, groups);
  if (!terminal) {
    if (job.status === "running" || job.status === "queued" || job.status === "blocked")
      await tx.put(pending, JSON.stringify(groups));
    if (job.status === "blocked") await recordInterrupted(tx, job, plan);
    return;
  }
  await tx.remove(pending);
  const passing = job.status === "passed";
  if (
    job.shards.length !== plan.shards.length ||
    job.shards.some((shard) => shard.state !== "passed" && (passing || shard.state !== "failed")) ||
    (passing && (verdict.status !== "passed" || Object.keys(groups).length))
  )
    return;
  await finalize(tx, scope, job, plan, groups);
}

export async function reviewIncident(
  tx: HostTransaction,
  id: string,
  jobId: string,
  decision: "assign" | "resolve",
  owner: string,
  expectedOwner?: string | null,
  expectedUpdatedAt?: number,
): Promise<HostIncident> {
  ensureHost(
    isHash(id) &&
      hostName(jobId) &&
      hostName(owner) &&
      (decision === "assign" || decision === "resolve") &&
      (expectedOwner == null || hostName(expectedOwner)) &&
      (expectedUpdatedAt === undefined ||
        (Number.isSafeInteger(expectedUpdatedAt) && expectedUpdatedAt >= 0)),
    "Invalid incident review.",
  );
  const scope = await tx.get(journal(jobId));
  ensureHost(scope, "Incident changed. Refresh the inbox.", 409);
  const key = bucket(scope, id);
  const rows = await read<Bucket>(tx, key, {});
  const entry = rows[id];
  const item = entry?.incident;
  ensureHost(
    item?.lastJob === jobId &&
      (expectedOwner === undefined || (item.owner ?? null) === expectedOwner) &&
      (expectedUpdatedAt === undefined || item.updatedAt === expectedUpdatedAt),
    "Incident changed. Refresh the inbox.",
    409,
  );
  if (decision === "resolve") {
    ensureHost(
      item.state === "passing",
      "A verified clean run covering every affected test is required.",
      409,
    );
    item.state = "resolved";
  }
  item.owner = owner;
  // Distinct revisions even when two reviewers act within one database tick.
  item.updatedAt = Math.max(await tx.now(), item.updatedAt + 1);
  refresh(entry);
  await tx.put(key, JSON.stringify(rows));
  await publish(tx, [item]);
  return item;
}

// A repeated execution ID can invalidate a failure, the clean comparison it
// relied on, or evidence used for resolution. Retract only affected signals.
export async function invalidateIncidents(tx: HostTransaction, jobId: string): Promise<void> {
  await tx.remove(staging(jobId));
  const scope = await tx.get(journal(jobId));
  if (!scope) return;
  const history = await read<Baseline[]>(tx, baselines(scope), []);
  const remaining = history.filter((b) => b.jobId !== jobId);
  if (remaining.length !== history.length)
    await tx.put(baselines(scope), JSON.stringify(remaining));
  const now = await tx.now();
  const changed: HostIncident[] = [];
  for (const key of await tx.keys(prefix(scope))) {
    const rows = await read<Bucket>(tx, key, {});
    let dirty = false;
    for (const entry of Object.values(rows)) {
      const { incident, signals } = entry;
      const retracted = incident.lastJob === jobId && incident.state !== "open";
      const invalid = signals?.evidence.jobId === jobId && !signals.invalid;
      const comparison = signals?.baseline?.jobId === jobId;
      if (!retracted && !invalid && !comparison) continue;
      if (invalid || retracted) {
        incident.state = "open";
        incident.possibleFlake = false;
        if (signals) delete signals.recoveredOnSameBuild;
      }
      if (signals) {
        if (invalid) signals.invalid = true;
        if (comparison || invalid) delete signals.baseline;
      }
      incident.updatedAt = Math.max(now, incident.updatedAt + 1);
      refresh(entry);
      changed.push(incident);
      dirty = true;
    }
    if (dirty) await tx.put(key, JSON.stringify(rows));
  }
  await publish(tx, changed);
}
