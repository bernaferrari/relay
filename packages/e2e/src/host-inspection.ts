import {
  mediaKinds,
  operationNames,
  type FleetInspection,
  type FleetFocus,
  type FleetMedia,
} from "@relay/protocol/fleet";
import type { Report } from "e2e";
import type { HostTransaction } from "./host-storage.js";
import type { Job } from "./host-job.js";
import { inspect, type Receipt } from "./fleet-report.js";
import { fingerprint, type FleetPlan } from "./fleet-plan.js";
import { ensureHost, isHash } from "./host-model.js";
import { diagnose } from "./fleet-investigate.js";

type Case = Report["run"]["results"][number];
type Artifact = Case["attempts"][number]["artifacts"][number];
const millis = (v: number) =>
  Number.isFinite(v) && v > 0 ? Math.min(Number.MAX_SAFE_INTEGER, Math.round(v)) : 0;
const status = (s: string) =>
  s === "passed"
    ? ("passed" as const)
    : s === "failed"
      ? ("failed" as const)
      : ("unknown" as const);
function operation(input: string) {
  const api = typeof input === "string" ? input : "";
  const name = api.split(".").at(-1);
  if (api.startsWith("expect")) return "Check";
  if (api === "test.step") return "Step";
  if (api.startsWith("agent.")) return "Agent action";
  return operationNames.find((op) => op === name) ?? "Action";
}
type Entry = { index: number; passed: boolean; durationMs: number };
const bucket = (id: string, hash: string) => "checks:" + id + ":" + hash[0];
// A fixed number of small buckets per run keeps a search independent of
// report sizes. A later invalidation is authoritative over this index.
export async function indexResults(
  tx: HostTransaction,
  id: string,
  result: ReturnType<typeof inspect>,
) {
  if (result.late || result.infrastructure) return;
  const updates = new Map<string, Record<string, Entry>>();
  for (const test of result.tests) {
    const hash = fingerprint(test.id),
      key = bucket(id, hash);
    let group = updates.get(key);
    if (!group) {
      group = JSON.parse((await tx.get(key)) ?? "{}") as Record<string, Entry>;
      updates.set(key, group);
    }
    group[hash] = { index: result.index, passed: test.clean, durationMs: millis(test.durationMs) };
  }
  for (const [key, value] of updates) await tx.put(key, JSON.stringify(value));
}
// Read the same verified index used for investigations, once per bucket.
// Callers check the current job and batch verdicts for later invalidations.
export async function indexedChecks(tx: HostTransaction, id: string) {
  const checks = new Map<string, Entry>();
  for (const prefix of "0123456789abcdef") {
    const value = await tx.get(bucket(id, prefix));
    if (!value) continue;
    const group: Record<string, Entry> = JSON.parse(value);
    for (const [hash, item] of Object.entries(group)) {
      if (isHash(hash) && hash[0] === prefix) checks.set(hash, item);
    }
  }
  return checks;
}
async function previous(tx: HostTransaction, current: Job, hash: string) {
  const rows: FleetInspection["history"] = [];
  for (const id of JSON.parse((await tx.get("recent")) ?? "[]") as string[]) {
    if (rows.length === 16) break;
    if (current.id === id) continue;
    const match = (JSON.parse((await tx.get(bucket(id, hash))) ?? "{}") as Record<string, Entry>)[
      hash
    ];
    if (!match) continue;
    const raw = await tx.get("job:" + id);
    if (!raw) continue;
    const job = JSON.parse(raw) as Job;
    const batch = job.shards[match.index - 1];
    if (
      !batch ||
      job.target !== current.target ||
      job.createdAt >= current.createdAt ||
      !(batch.state === "passed" || batch.state === "failed") ||
      batch.passedTests === undefined
    )
      continue;
    rows.push({
      ...match,
      jobId: id,
      createdAt: job.createdAt,
      digest: job.digest,
      sameBuild: job.artifactDigest === current.artifactDigest,
      sameProject: job.projectDigest === current.projectDigest,
      available: job.prunedAt === undefined,
    });
  }
  return rows.sort((a, b) => b.createdAt - a.createdAt);
}
export function mediaType(file: Artifact) {
  if (!file || file.redaction !== "complete" || !isHash(file.sha256)) return;
  const mime = mediaKinds.find((t) => t === file.mediaType);
  if (
    mime &&
    ((mime.startsWith("image/") && file.kind === "screenshot") ||
      (mime.startsWith("video/") && file.kind === "video") ||
      (mime === "text/plain" && file.kind === "log"))
  )
    return mime;
}
export function artifacts(
  row: Case,
  add: (file: Artifact, attempt: number, step?: number) => void,
) {
  row.attempts.slice(0, 20).forEach((a, i) => {
    const byId = new Map<string, number>();
    a.steps.slice(0, 2000).forEach((s, j) => {
      for (const ref of s.artifacts ?? []) byId.set(ref, j + 1);
    });
    for (const file of a.artifacts ?? []) if (file) add(file, i + 1, byId.get(file.id));
  });
}
export async function inspectCase(
  tx: HostTransaction,
  job: Job,
  plan: FleetPlan,
  focus: FleetFocus,
  evidence: { receipt: Receipt; report: string },
): Promise<FleetInspection> {
  const { caseHash, index } = focus;
  ensureHost(
    isHash(caseHash) && job.digest === focus.digest && focus.jobId === job.id,
    "Check the selected run.",
    409,
  );
  let selected: Case | undefined;
  const result = inspect(
    plan,
    plan.shards[index - 1]!,
    evidence.receipt,
    Buffer.from(evidence.report, "base64"),
    {
      capture(rows) {
        selected = rows.find((r) => r.kind === "test" && fingerprint(r.id) === caseHash);
      },
    },
  );
  const row = selected as Case | undefined;
  const test = result.tests.find((t) => fingerprint(t.id) === caseHash);
  ensureHost(row && test, "No such case in this batch.", 404);
  const diagnosis = diagnose(row);
  const kind = diagnosis.kind;
  const category =
    kind === "pending" ||
    kind === "unfinished" ||
    kind === "invalid" ||
    kind === "deadline" ||
    kind === "run"
      ? "review"
      : kind;
  const blocked = result.late || result.infrastructure;
  const times = row.attempts.map((a) => Date.parse(a.startedAt)).filter(Number.isFinite);
  const base = times.length ? Math.min(...times) : evidence.receipt.startedAt;
  function offset(stamp?: string) {
    const value = stamp ? Date.parse(stamp) - base : NaN;
    return Number.isFinite(value) ? millis(value) : undefined;
  }
  const media: FleetMedia[] = [];
  const seen = new Set<string>();
  artifacts(row, (file, attempt, step) => {
    const type = mediaType(file),
      hash = file.sha256;
    if (!type || !hash || seen.has(hash) || media.length >= 100) return;
    seen.add(hash);
    media.push({
      type,
      hash,
      attempt,
      step,
      atMs: offset(file.startedAt ?? row.attempts[attempt - 1]?.steps[(step ?? 0) - 1]?.startedAt),
    });
  });
  let remaining = 2000,
    truncated = row.attempts.length > 20;
  const attempts = row.attempts.slice(0, 20).map((a, i) => {
    const items = a.steps.slice(0, remaining);
    remaining -= items.length;
    truncated ||= a.steps.length > items.length;
    return {
      index: i + 1,
      status: status(a.status),
      durationMs: millis(a.durationMs),
      atMs: offset(a.startedAt),
      cleaned: a.cleanup === "complete" && !a.secondaryErrors.length,
      steps: items.map((s, j) => {
        const line = s.source?.line;
        return {
          index: j + 1,
          status: status(s.status),
          durationMs: millis(s.durationMs),
          atMs: offset(s.startedAt),
          operation: operation(s.api),
          line: line && Number.isSafeInteger(line) && line > 0 ? line : undefined,
        };
      }),
    };
  });
  return {
    focus,
    reportHash: evidence.receipt.sha256,
    durationMs: millis(test.durationMs),
    result: blocked ? "blocked" : test.clean ? "passed" : "review",
    category: blocked ? "infrastructure" : test.clean ? "passed" : category,
    mixed: diagnosis.mixed,
    truncated,
    attempts,
    media,
    history: await previous(tx, job, caseHash),
  };
}
