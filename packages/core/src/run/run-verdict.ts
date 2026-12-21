/**
 * One answer for "did it work?", shared by the CLI, `relay ci`, and agents:
 * passed, failed (the product misbehaved), or blocked (Relay could not finish:
 * a device, sign-in, or harness problem), with each authored step's result
 * and, for the step that stopped the run, what was expected and what Relay saw.
 */
import { join } from "node:path";
import type { AppMapScenarioTestStep } from "@relay/protocol";
import {
  visibleCheckEvidence,
  failingStepFrame,
  plainRunReason as plainReason,
} from "@relay/protocol";
import type { PersistedRun } from "./run-store.js";
import { e2eRunVerdict } from "./e2e-run-verdict.js";

export type RunVerdictStatus = "passed" | "failed" | "blocked" | "cancelled" | "running";

export type RunVerdictStepReplay = {
  /** cache: replayed the saved path without a model. model: resolved by the
   * model this run. re-resolved: the saved path no longer matched and the
   * model resolved the step again. */
  source: "cache" | "model" | "re-resolved";
  detail?: string;
};

export type RunVerdictStep = {
  /** Authored step id; stable across runs. */
  id: string;
  title: string;
  kind?: "action" | "check";
  status: "passed" | "failed" | "not-run";
  expected?: string;
  saw?: string;
  /** Absolute path of the most useful screenshot for this step. */
  screenshot?: string;
  /** How a plain-English step was carried out, when the run recorded it. */
  replay?: RunVerdictStepReplay;
};

export type RunVerdict = {
  runId: string;
  title: string;
  status: RunVerdictStatus;
  /** One line a person or agent can repeat as-is. */
  summary: string;
  /** Why the run did not pass, in Relay's words. */
  reason?: string;
  durationMs?: number;
  device?: string;
  /** Plain-English steps replayed from their saved path / re-resolved by the
   * model after the saved path no longer matched. Counts only; the pass/fail
   * taxonomy never changes. */
  replayedSteps?: number;
  reResolvedSteps?: number;
  steps: RunVerdictStep[];
};

const CAPTION_STEP = /^(?:Capture for review · )?step:([^:]+):(.*)$/u;

function statusFor(run: Pick<PersistedRun, "outcome" | "status">): RunVerdictStatus {
  switch (run.outcome) {
    case "passed":
      return "passed";
    case "product-failure":
      return "failed";
    case "cancelled":
      return "cancelled";
    case "harness-failure":
    case "uncertain":
      return "blocked";
    default:
      return /^(?:queued|running|paused)$/u.test(run.status) ? "running" : "blocked";
  }
}

function testIdFor(run: PersistedRun): string | undefined {
  const plan = run.artifacts.find((artifact) => artifact.kind === "app-map-test-plan")?.data as
    | { test?: { id?: unknown; name?: unknown } }
    | undefined;
  return typeof plan?.test?.id === "string" ? plan.test.id : undefined;
}

export function buildRunVerdict(
  run: PersistedRun,
  authored?: { name?: string; steps: readonly AppMapScenarioTestStep[] },
): RunVerdict {
  const status = statusFor(run);
  const imported = e2eRunVerdict(run, status);
  if (imported) return imported;
  const intents = new Map<string, { title: string; kind?: "action" | "check" }>();
  for (const step of authored?.steps ?? []) {
    intents.set(step.id, {
      title: step.intent,
      ...(step.kind === "validation"
        ? { kind: "check" as const }
        : step.kind === "instruction"
          ? { kind: "action" as const }
          : {}),
    });
  }
  // Titles the run itself recorded, for tests that changed or were removed.
  for (const artifact of run.artifacts) {
    const data = artifact.data as { id?: unknown; title?: unknown } | undefined;
    if (
      artifact.kind === "campaign-check-result" &&
      typeof data?.id === "string" &&
      typeof data.title === "string" &&
      !intents.has(data.id)
    )
      intents.set(data.id, { title: data.title });
  }
  for (const frame of run.frames) {
    const match = CAPTION_STEP.exec(frame.caption);
    if (match && !intents.has(match[1]!)) intents.set(match[1]!, { title: match[2]!.trim() });
  }

  // Each authored step's own result, when the run kept one.
  const checkErrors = new Map<string, string>();
  for (const artifact of run.artifacts) {
    const data = artifact.data as { id?: unknown; error?: unknown } | undefined;
    if (
      artifact.kind === "campaign-check-result" &&
      typeof data?.id === "string" &&
      typeof data.error === "string" &&
      !checkErrors.has(data.id)
    )
      checkErrors.set(data.id, data.error);
  }
  // Plain-English replay provenance: which authored steps ran their saved
  // path, which the model resolved, and which had to be re-resolved after the
  // saved path no longer matched. Joined through the frozen plan because act
  // artifacts key on compiled recipe steps, not authored Test steps.
  const testStepByRecipeStep = new Map<string, string>();
  const planArtifact = run.artifacts.find((artifact) => artifact.kind === "app-map-test-plan")
    ?.data as
    | { stepProvenance?: Array<{ recipeStepId?: unknown; testStepId?: unknown }> }
    | undefined;
  for (const item of planArtifact?.stepProvenance ?? [])
    if (typeof item.recipeStepId === "string" && typeof item.testStepId === "string")
      testStepByRecipeStep.set(item.recipeStepId, item.testStepId);
  const replayByStep = new Map<string, RunVerdictStepReplay>();
  const missedRecipeSteps = new Set<string>();
  for (const artifact of run.artifacts) {
    const data = artifact.data as { action?: unknown; recipeStepId?: unknown } | undefined;
    if (
      (artifact.kind === "act-decision" || artifact.kind === "check-decision") &&
      data?.action === "cache-miss" &&
      typeof data.recipeStepId === "string"
    )
      missedRecipeSteps.add(data.recipeStepId);
  }
  for (const artifact of run.artifacts) {
    const data = artifact.data as { recipeStepId?: unknown; source?: unknown } | undefined;
    if (
      (artifact.kind !== "act-result" && artifact.kind !== "check-result") ||
      typeof data?.recipeStepId !== "string"
    )
      continue;
    const testStepId = testStepByRecipeStep.get(data.recipeStepId);
    if (!testStepId || replayByStep.has(testStepId)) continue;
    if (data.source === "cache") {
      replayByStep.set(testStepId, { source: "cache" });
    } else if (data.source === "model") {
      replayByStep.set(
        testStepId,
        missedRecipeSteps.has(data.recipeStepId)
          ? { source: "re-resolved", detail: "re-resolved after the saved path no longer matched" }
          : { source: "model" },
      );
    }
  }

  const traceById = new Map(run.steps.map((step) => [step.id, step]));
  const order: string[] = [];
  const byStep = new Map<
    string,
    { failed: boolean; frames: string[]; log?: string; startedAt?: number; finishedAt?: number }
  >();
  for (const join_ of [...(run.testStepEvidence ?? [])].sort(
    (a, b) => a.traceStepIndex - b.traceStepIndex,
  )) {
    if (!byStep.has(join_.testStepId)) {
      order.push(join_.testStepId);
      byStep.set(join_.testStepId, { failed: false, frames: [] });
    }
    const entry = byStep.get(join_.testStepId)!;
    const trace = traceById.get(join_.traceStepId);
    if (trace?.status === "error") {
      entry.failed = true;
      entry.log = trace.log;
    }
    entry.frames.push(...join_.evidence.framePaths, ...(trace?.frames.map((f) => f.path) ?? []));
    if (trace?.startedAt !== undefined)
      entry.startedAt = Math.min(entry.startedAt ?? trace.startedAt, trace.startedAt);
    if (trace?.finishedAt !== undefined)
      entry.finishedAt = Math.max(entry.finishedAt ?? trace.finishedAt, trace.finishedAt);
  }
  // Every frame the run kept, for the step that stopped it.
  const runFrames = [...run.frames, ...run.steps.flatMap((step) => step.frames)];
  const failureScreenshot = (entry?: {
    frames: string[];
    startedAt?: number;
    finishedAt?: number;
  }) =>
    failingStepFrame({
      stepFrames: (entry?.frames ?? []).map((path) => ({ path })),
      runFrames,
      ...(entry?.startedAt === undefined ? {} : { startedAt: entry.startedAt }),
      ...(entry?.finishedAt === undefined ? {} : { finishedAt: entry.finishedAt }),
    })?.path;
  for (const id of intents.keys()) if (!byStep.has(id)) order.push(id);

  const judged = run.artifacts
    .filter((artifact) => artifact.kind === "visual-evaluation")
    .map((artifact) => (artifact.data as { summary?: unknown; status?: unknown }) ?? {});
  const failedJudgement = judged.find((item) => item.status !== "pass");
  const runReason = plainReason(run.error);
  let reachedFailure = false;
  const steps: RunVerdictStep[] = order.map((id) => {
    const entry = byStep.get(id);
    const meta = intents.get(id);
    const title = meta?.title ?? id;
    const screenshot = entry?.frames.at(-1);
    const replay = replayByStep.get(id);
    const base = {
      id,
      title,
      ...(meta?.kind ? { kind: meta.kind } : {}),
      ...(screenshot && run.dir ? { screenshot: join(run.dir, screenshot) } : {}),
      ...(replay ? { replay } : {}),
    };
    if (!entry || reachedFailure) return { ...base, status: "not-run" as const };
    if (!entry.failed) return { ...base, status: "passed" as const };
    reachedFailure = true;
    // The step that stopped the run shows the screen at that moment.
    const failureShot = failureScreenshot(entry);
    if (failureShot && run.dir) base.screenshot = join(run.dir, failureShot);
    const trace = run.steps.find(
      (item) =>
        item.status === "error" &&
        run.testStepEvidence?.some(
          (join) => join.traceStepId === item.id && join.testStepId === id,
        ),
    );
    const evidence = trace && visibleCheckEvidence(run.error, trace, run.artifacts ?? []);
    if (evidence)
      return {
        ...base,
        kind: "check" as const,
        status: "failed" as const,
        expected: evidence.expected,
        saw: evidence.observed,
      };
    const saw =
      (meta?.kind === "check" && typeof failedJudgement?.summary === "string"
        ? failedJudgement.summary
        : undefined) ??
      plainReason(checkErrors.get(id)) ??
      runReason ??
      plainReason(entry.log);
    return { ...base, status: "failed" as const, expected: title, ...(saw ? { saw } : {}) };
  });
  // A run that stopped outside any authored step still blames the next one.
  if (status !== "passed" && status !== "running" && !steps.some((s) => s.status === "failed")) {
    const next = steps.find((step) => step.status === "not-run");
    if (next) {
      const lastScreen = [...runFrames].sort((a, b) => a.capturedAt - b.capturedAt).at(-1)?.path;
      if (!next.screenshot && lastScreen && run.dir) next.screenshot = join(run.dir, lastScreen);
      next.status = "failed";
      next.expected = next.title;
      if (runReason) next.saw = runReason;
    }
  }

  // A destination guard can fail after a successful input, before the
  // next authored assertion runs. Keep the original step id for evidence.
  const mismatch = /^Expected “(.+?)”, but saw “(.+?)”\.?$/u.exec(runReason ?? "");
  const transition = steps.find(
    (step) =>
      step.status === "failed" &&
      step.kind === "action" &&
      run.steps.some(
        (trace) =>
          trace.status === "error" &&
          trace.recipeStepId?.startsWith("relay-destination-") &&
          planArtifact?.stepProvenance?.some(
            (p) => p.recipeStepId === trace.recipeStepId && p.testStepId === step.id,
          ),
      ),
  );
  if (transition && mismatch) {
    transition.expected = mismatch[1]!;
    transition.saw = mismatch[2]!;
    transition.title = `Screen after ${transition.title.replace(/^Click /u, "clicking ")}`;
    transition.kind = "check";
  }
  const passedCount = steps.filter((step) => step.status === "passed").length;
  // Steps after a failure that the runner marked blocked simply did not run.
  const failedStep = steps.find((step) => step.status === "failed");
  const title = authored?.name ?? run.title ?? testIdFor(run) ?? run.action;
  const failureDetail = transition && mismatch ? runReason : (failedStep?.saw ?? runReason);
  const failedTitle = failedStep?.title.includes("“") ? failedStep.title : `“${failedStep?.title}”`;
  const summary =
    status === "passed"
      ? `Passed · ${passedCount} of ${steps.length} steps`
      : status === "running"
        ? `Running · ${passedCount} of ${steps.length} steps so far`
        : status === "cancelled"
          ? "Cancelled"
          : `${status === "failed" ? "Failed" : "Blocked"}${failedStep ? ` at ${failedTitle}` : ""}${failureDetail ? `: ${failureDetail}` : ""}`;
  const replayedSteps = steps.filter((step) => step.replay?.source === "cache").length;
  const reResolvedSteps = steps.filter((step) => step.replay?.source === "re-resolved").length;
  return {
    runId: run.id,
    title,
    status,
    summary,
    ...(status !== "passed" && failureDetail ? { reason: failureDetail } : {}),
    ...(run.durationMs !== undefined ? { durationMs: run.durationMs } : {}),
    ...(run.deviceName || run.serial ? { device: run.deviceName ?? run.serial } : {}),
    ...(replayedSteps ? { replayedSteps } : {}),
    ...(reResolvedSteps ? { reResolvedSteps } : {}),
    steps,
  };
}

export { testIdFor as runTestId, plainReason };
