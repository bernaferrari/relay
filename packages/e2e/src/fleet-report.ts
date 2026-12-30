import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { join } from "node:path";
import type { Report } from "e2e";
import { FleetPage } from "./fleet-html.js";
import { atomicJson } from "./import-run.js";
import {
  distribute,
  fingerprint,
  forecast,
  rehearsalTarget,
  runnerVersion,
  sha,
  type FleetPlan,
  type Shard,
} from "./fleet-plan.js";

export type Receipt = {
  planDigest: string;
  sha256: string;
  slot: number;
  artifactDirectory: string;
  exitCode: number;
  startedAt: number;
  finishedAt: number;
};

export function verifyPlan(plan: FleetPlan, digest: string) {
  const hash = (s: string) => typeof s === "string" && /^[\da-f]{64}$/.test(s);
  const ids = new Set<string>();
  if (
    (plan.version !== 1 && plan.version !== 2) ||
    typeof plan.target !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(plan.target) ||
    plan.runner !== runnerVersion ||
    !hash(plan.projectDigest) ||
    !hash(plan.artifactDigest) ||
    !hash(plan.inventoryDigest) ||
    (plan.failureSource !== undefined && (plan.version !== 1 || !hash(plan.failureSource))) ||
    fingerprint(plan) !== digest ||
    !Number.isInteger(plan.machines) ||
    plan.machines < 1 ||
    plan.machines > 128 ||
    !Number.isSafeInteger(plan.createdAt) ||
    plan.createdAt < 0 ||
    !Number.isSafeInteger(plan.deadline) ||
    plan.deadline <= plan.createdAt ||
    plan.deadline - plan.createdAt > 86400000 ||
    !Array.isArray(plan.shards) ||
    plan.shards.length < 1 ||
    plan.shards.length > 128 ||
    plan.shards.some(
      (s, i) =>
        s.index !== i + 1 ||
        !Array.isArray(s.ids) ||
        s.ids.length < 1 ||
        !Number.isFinite(s.estimateMs) ||
        s.estimateMs <= 0,
    )
  )
    throw new Error("Invalid or stale fleet plan");
  for (const shard of plan.shards)
    for (const id of shard.ids) {
      if (typeof id !== "string" || !id || ids.has(id))
        throw new Error("Invalid or overlapping fleet tests");
      ids.add(id);
    }
  if (ids.size > 10000) throw new Error("Too many fleet tests");
  if (plan.timing !== undefined) {
    const timing = plan.timing;
    if (
      !timing ||
      !Number.isSafeInteger(timing.learnedTests) ||
      timing.learnedTests < 0 ||
      timing.learnedTests > ids.size ||
      !Number.isSafeInteger(timing.reserveMs) ||
      timing.reserveMs < 0 ||
      timing.reserveMs > 86400000
    )
      throw new Error("Invalid fleet scheduling estimates.");
  }
  if (
    plan.version === 2 &&
    (plan.transport !== "artifacts" ||
      typeof plan.cycleId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(plan.cycleId) ||
      !Array.isArray(plan.assignment) ||
      fingerprint(distribute(plan).assignment) !== fingerprint(plan.assignment))
  )
    throw new Error("Invalid portable shard assignment");
}

// Apply the same file limits to shared storage as to imported job artifacts.
export async function readEvidence(path: string, limit = 16384) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > limit) throw Error("Invalid or oversized evidence");
    const bytes = await file.readFile();
    if (bytes.length !== stat.size) throw Error("Evidence changed while reading");
    return bytes;
  } finally {
    await file.close();
  }
}

export async function readPlan(run: string): Promise<FleetPlan> {
  const { plan, digest } = JSON.parse(
    (await readEvidence(join(run, "plan.json"), 8 * 1024 * 1024)).toString(),
  );
  verifyPlan(plan, digest);
  return plan;
}

export const part = (run: string, index: number) => join(run, "shard-" + index);
export const evidence = (dir: string) => join(dir, "report.json");

type Run = Report["run"];
type Result = Run["results"][number];
type Attempt = Result["attempts"][number];
type Group = Run["serialGroups"][number];

const nonempty = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;
const validDuration = (ms: number) =>
  Number.isFinite(ms) && ms >= 0 && ms <= Number.MAX_SAFE_INTEGER / 10000;
const artifact = (value: unknown): value is string =>
  typeof value === "string" && /^\.relay\/fleet-[A-Za-z0-9]{6}$/.test(value);

function cleanAttempt(attempt: Attempt | Group["attempts"][number]) {
  return (
    attempt.status === "passed" &&
    (attempt.index === undefined || attempt.index === 0) &&
    attempt.shard === undefined &&
    attempt.cleanup === "complete" &&
    attempt.error === undefined &&
    Array.isArray(attempt.secondaryErrors) &&
    attempt.secondaryErrors.length === 0 &&
    validDuration(attempt.durationMs)
  );
}

function selectedResults(run: Run) {
  const ids = new Set<string>();
  const selected: Result[] = [];
  for (const row of run.results) {
    const key = row.kind + ":" + row.id;
    if (
      (row.kind !== "test" && row.kind !== "setup") ||
      !nonempty(row.id) ||
      ids.has(key) ||
      typeof row.selected !== "boolean" ||
      !Array.isArray(row.attempts) ||
      row.shard !== undefined
    )
      throw Error("Invalid or duplicate result");
    ids.add(key);
    if (row.selected) selected.push(row);
    else if (row.status !== "skipped" || row.attempts.length || row.serialGroupId !== undefined)
      throw Error("Unexpected execution outside selection");
  }
  return selected;
}

function validateAttempts(run: Run, result: Result, ids: Map<string, Result>) {
  for (const attempt of result.attempts) {
    if (
      !Array.isArray(attempt.secondaryErrors) ||
      !Array.isArray(attempt.steps) ||
      attempt.steps.some((step: Attempt["steps"][number]) => !nonempty(step.api)) ||
      (run.specVersion !== undefined &&
        (!nonempty(attempt.id) || !Number.isInteger(attempt.index))) ||
      (attempt.startedAt !== undefined &&
        !(
          typeof attempt.startedAt === "string" &&
          Date.parse(attempt.startedAt) >= Date.parse(run.startedAt) &&
          Date.parse(attempt.startedAt) <= Date.parse(run.finishedAt)
        ))
    )
      throw Error("Invalid attempt evidence");
    if (attempt.id === undefined) continue;
    if (!nonempty(attempt.id) || (ids.has(attempt.id) && ids.get(attempt.id) !== result))
      throw Error("Invalid or reused attempt ID");
    ids.set(attempt.id, result);
  }
}

// E2E stores the steps of serial tests on the shared attempt, leaving the
// result's own attempts empty. Resolve each member once, before any consumer
// reads it. A retry or failed session cannot certify any member of the group.
function serialMembers(run: Run, selected: Result[]) {
  const groups = new Map<string, Map<string, Result>>();
  for (const row of selected) {
    if (row.serialGroupId === undefined) continue;
    const rows = groups.get(row.serialGroupId) ?? new Map<string, Result>();
    if (
      !nonempty(row.serialGroupId) ||
      !nonempty(row.testId) ||
      rows.has(row.testId) ||
      row.attempts.length
    )
      throw Error("Invalid serial result");
    rows.set(row.testId, row);
    groups.set(row.serialGroupId, rows);
  }
  const unclean = new Set<string>();
  for (const group of run.serialGroups ?? []) {
    const rows = groups.get(group.id);
    if (
      !rows ||
      !Array.isArray(group.memberTestIds) ||
      group.memberTestIds.length !== rows.size ||
      new Set(group.memberTestIds).size !== rows.size ||
      !Array.isArray(group.attempts)
    )
      throw Error("Invalid serial group");
    groups.delete(group.id);
    const [session] = group.attempts;
    if (
      group.status !== "passed" ||
      group.skip !== undefined ||
      group.attempts.length !== 1 ||
      !cleanAttempt(session) ||
      session.cutRetry
    )
      unclean.add(group.id);
    for (const [index, id] of group.memberTestIds.entries()) {
      const row = rows.get(id);
      if (
        !row ||
        row.targetId !== group.targetId ||
        row.agent !== group.agent ||
        row.repeat !== group.repeat ||
        row.platform !== group.platform
      )
        throw Error("Mismatched serial member");
      row.attempts = group.attempts.map((attempt) => {
        const member = attempt.members[index];
        if (
          !Array.isArray(attempt.members) ||
          attempt.members.length !== rows.size ||
          member?.index !== index ||
          member.testId !== id ||
          !Array.isArray(member.secondaryErrors) ||
          !Array.isArray(attempt.secondaryErrors)
        )
          throw Error("Invalid serial attempt");
        return {
          ...member,
          index: attempt.index,
          cleanup: attempt.cleanup,
          artifacts: attempt.artifacts,
          error: member.error ?? attempt.error,
          secondaryErrors: [...member.secondaryErrors, ...attempt.secondaryErrors],
        };
      });
    }
  }
  if (groups.size) throw Error("Missing serial group");
  return unclean;
}

export function inspect(
  plan: FleetPlan,
  shard: Shard,
  receipt: Receipt,
  bytes: Buffer,
  page?: Pick<FleetPage, "capture">,
) {
  if (
    receipt.planDigest !== fingerprint(plan) ||
    receipt.sha256 !== sha(bytes) ||
    !Number.isInteger(receipt.slot) ||
    receipt.slot < 1 ||
    receipt.slot > plan.machines ||
    (plan.version === 2 && plan.assignment[shard.index - 1] !== receipt.slot) ||
    !Number.isSafeInteger(receipt.startedAt) ||
    !Number.isSafeInteger(receipt.finishedAt) ||
    receipt.startedAt < plan.createdAt ||
    receipt.startedAt > receipt.finishedAt ||
    !artifact(receipt.artifactDirectory)
  )
    throw new Error("Stale or mismatched receipt");
  const doc: Report = JSON.parse(bytes.toString());
  const { run } = doc;
  if (
    doc.schemaVersion !== "report-1" ||
    (run.specVersion !== undefined &&
      (run.specVersion !== "0.1" || !run.summary || !run.serialGroups)) ||
    run.runner.name !== "e2e" ||
    run.runner.version !== plan.runner ||
    run.shard?.index !== (plan.failureSource ? 1 : shard.index) ||
    run.shard.total !== (plan.failureSource ? 1 : plan.shards.length) ||
    run.merge !== undefined ||
    run.carried !== undefined ||
    run.explore !== undefined ||
    typeof run.startedAt !== "string" ||
    typeof run.finishedAt !== "string" ||
    !(
      Date.parse(run.startedAt) >= receipt.startedAt &&
      Date.parse(run.finishedAt) <= receipt.finishedAt &&
      Date.parse(run.startedAt) <= Date.parse(run.finishedAt)
    ) ||
    ![0, 1, 2, 3, 4, 130].includes(receipt.exitCode) ||
    run.exitCode !== receipt.exitCode ||
    !Array.isArray(run.targets) ||
    run.targets.length !== 1 ||
    run.targets[0].id !== plan.target ||
    !Array.isArray(run.errors) ||
    !Array.isArray(run.results) ||
    (run.serialGroups !== undefined && !Array.isArray(run.serialGroups)) ||
    !nonempty(run.id)
  )
    throw new Error("Wrong upstream report");
  const selected = selectedResults(run);
  const uncleanGroups = serialMembers(run, selected);
  const attemptIds = new Map<string, Result>();
  const todo = new Set(shard.ids);
  const late = receipt.finishedAt > plan.deadline;
  let infrastructure =
    run.exitCode > 1 ||
    run.errors.length > 0 ||
    (run.status !== "passed" && run.status !== "failed");
  const tests: {
    id: string;
    title: string;
    file: string;
    status: string;
    clean: boolean;
    durationMs: number;
  }[] = [];
  for (const result of selected) {
    const [attempt] = result.attempts;
    if (
      result.targetId !== plan.target ||
      !Array.isArray(result.titlePath) ||
      result.titlePath.some((s: unknown) => typeof s !== "string") ||
      typeof result.file !== "string"
    )
      throw Error("Invalid result evidence");
    validateAttempts(run, result, attemptIds);
    const clean =
      result.status === "passed" &&
      result.expectedFailure === undefined &&
      result.skip === undefined &&
      (result.serialGroupId === undefined || !uncleanGroups.has(result.serialGroupId)) &&
      result.attempts.length === 1 &&
      cleanAttempt(attempt) &&
      attempt.skip === undefined &&
      attempt.failure === undefined &&
      attempt.expectedFailure === undefined &&
      attempt.steps.every((step) => step.status === "passed" && step.error === undefined);
    if (result.kind === "setup") {
      if (!clean) infrastructure = true;
      continue;
    }
    if (!todo.delete(result.id)) throw new Error("Unexpected or duplicate result");
    tests.push({
      id: result.id,
      title: result.titlePath.join(" › "),
      file: result.file,
      status: result.status,
      clean,
      durationMs: attempt && validDuration(attempt.durationMs) ? attempt.durationMs : 0,
    });
  }
  if (todo.size) throw new Error("Shard has missing results");
  const allClean = tests.every((test) => test.clean);
  if (allClean && (run.exitCode !== 0 || run.status !== "passed")) infrastructure = true;
  const passed = allClean && !late && !infrastructure;
  const summary = run.summary;
  if (
    passed &&
    summary !== undefined &&
    (summary.discovered !== run.results.length ||
      summary.selected !== selected.length ||
      summary.executed !== selected.length ||
      summary.passed !== selected.length ||
      summary.failed !== 0 ||
      summary.skipped !== 0 ||
      summary.interrupted !== 0 ||
      summary.flaky !== 0)
  )
    throw Error("Contradictory upstream summary");
  page?.capture(selected);
  return {
    index: shard.index,
    status: passed ? ("passed" as const) : ("failed" as const),
    slot: receipt.slot,
    artifactDirectory: receipt.artifactDirectory,
    report: "shard-" + shard.index + "/report.json",
    exitCode: receipt.exitCode,
    infrastructure,
    late,
    runId: run.id,
    elapsedMs: receipt.finishedAt - receipt.startedAt,
    finishedAt: receipt.finishedAt,
    tests,
  };
}

export async function inspectPart(
  dir: string,
  plan: FleetPlan,
  shard: Shard,
  page?: Pick<FleetPage, "capture">,
) {
  let sealed = false;
  try {
    if (!(await lstat(dir)).isDirectory()) throw new Error("Invalid shard directory");
    const receipt = JSON.parse((await readEvidence(join(dir, "result.json"))).toString());
    sealed = true;
    const owner = JSON.parse((await readEvidence(join(dir, "owner.json"))).toString());
    if (
      owner.slot !== receipt.slot ||
      owner.startedAt !== receipt.startedAt ||
      owner.planDigest !== receipt.planDigest ||
      owner.artifactDirectory !== receipt.artifactDirectory
    )
      throw new Error("Mismatched owner");
    return inspect(
      plan,
      shard,
      receipt,
      await readEvidence(evidence(dir), 128 * 1024 * 1024),
      page,
    );
  } catch (error) {
    if (sealed || (error as NodeJS.ErrnoException).code !== "ENOENT")
      return { index: shard.index, status: "invalid" as const };
    const claimed = await lstat(dir).catch(() => null);
    if (!claimed) return { index: shard.index, status: "pending" as const };
    const owner = await readEvidence(join(dir, "owner.json"))
      .then((bytes) => JSON.parse(bytes.toString()))
      .catch(() => null);
    return {
      index: shard.index,
      status: "unfinished" as const,
      slot:
        Number.isInteger(owner?.slot) && owner.slot >= 1 && owner.slot <= plan.machines
          ? owner.slot
          : undefined,
      startedAt:
        Number.isSafeInteger(owner?.startedAt) && owner.startedAt >= plan.createdAt
          ? owner.startedAt
          : undefined,
      artifactDirectory: artifact(owner?.artifactDirectory) ? owner.artifactDirectory : undefined,
    };
  }
}

export type FleetPart =
  | Awaited<ReturnType<typeof inspectPart>>
  | { index: number; status: "invalid"; duplicate: true; slot: number };

/** An execution ID can certify at most one shard. Invalidate every claimant
 * before publishing case verdicts or learning from observed durations. */
export async function readFleetParts(
  run: string,
  capture?: (shard: Shard) => Pick<FleetPage, "capture"> | undefined,
  expectedDigest?: string,
) {
  const plan = await readPlan(run);
  if (expectedDigest !== undefined && fingerprint(plan) !== expectedDigest)
    throw Error("The plan no longer matches the expected digest.");
  const results = [];
  const runs = new Set<string>();
  const duplicates = new Set<string>();
  for (const shard of plan.shards) {
    const result = await inspectPart(part(run, shard.index), plan, shard, capture?.(shard));
    if ("runId" in result) {
      if (runs.has(result.runId)) duplicates.add(result.runId);
      runs.add(result.runId);
    }
    results.push(result);
  }
  if (fingerprint(await readPlan(run)) !== fingerprint(plan)) throw Error("The fleet plan changed");
  const parts = results.map((result): FleetPart =>
    "runId" in result && duplicates.has(result.runId)
      ? { index: result.index, status: "invalid", duplicate: true, slot: result.slot }
      : result,
  );
  return { plan, parts };
}

export async function reportFleet(run: string, html?: string, expectedDigest?: string) {
  const page = html ? new FleetPage() : undefined;
  const { plan, parts } = await readFleetParts(run, () => page, expectedDigest);
  // Persist the gate verdict alongside the original upstream status. A clean
  // body alone cannot certify a case when setup, the runner or deadline failed.
  const shards = parts.map((s) =>
    "tests" in s && (s.infrastructure || s.late)
      ? { ...s, tests: s.tests.map((test) => ({ ...test, clean: false })) }
      : s,
  );
  const counts = { passed: 0, failed: 0, invalid: 0, pending: 0, unfinished: 0 };
  for (const s of shards) counts[s.status]++;
  const status =
    counts.invalid || counts.pending || counts.unfinished
      ? "incomplete"
      : counts.failed
        ? "failed"
        : "passed";
  const cases = shards.flatMap((s) =>
    "tests" in s ? s.tests.map((t) => ({ ...t, slot: s.slot, report: s.report })) : [],
  );
  const slowest = cases
    .slice()
    .sort((a, b) => b.durationMs - a.durationMs)
    .slice(0, 10);
  const failures = cases.filter((t) => !t.clean);
  const summary = {
    status,
    ...forecast(plan),
    ...(plan.target === rehearsalTarget ? { offline: true } : {}),
    counts,
    planDigest: fingerprint(plan),
    completedCases: cases.length,
    uncleanCases: failures.length,
    summaryFile: join(run, "summary.json"),
  };
  await atomicJson(join(run, "summary.json"), { ...summary, failures, slowest, results: shards });
  if (page && html) await page.write(html, plan, shards, summary.status);
  return summary;
}

export async function timingHistory(previous: string, target?: string) {
  const { parts, plan } = await readFleetParts(previous);
  if (target && plan.target !== target) throw Error("Choose timing history for the same target.");
  const history = new Map<string, number>();
  for (const result of parts) {
    if (result.status !== "passed") continue;
    const duration = result.tests.reduce((n, t) => n + t.durationMs, 0);
    const overhead = Math.max(0, result.elapsedMs - duration) / result.tests.length;
    for (const test of result.tests)
      if (Number.isFinite(test.durationMs + overhead))
        history.set(test.id, Math.max(1, Math.ceil(test.durationMs + overhead)));
  }
  return history;
}
