import { redactText, type PersistedRun, type TraceStep } from "@relay/core";
import {
  maxE2EStepsPerCase,
  maxE2EActionsPerStep,
  maxE2EActionsPerExecution,
  type E2EExecution,
} from "@relay/protocol";

type Case = NonNullable<E2EExecution["results"]>[number];
type Step = NonNullable<Case["steps"]>[number];
type Action = NonNullable<Step["actions"]>[number];
type Path = Pick<Case, "durationMs" | "stepsKind" | "steps" | "stepsTruncated">;
type Evidence = Pick<PersistedRun, "steps" | "attempts" | "durationMs"> &
  Partial<Pick<PersistedRun, "frames">>;

const actions = new Map<string, Action["label"]>([
  ["app.open", "Open app"],
  ["app.screenshot", "Capture screen"],
  ["app.snapshot", "Read screen"],
  ["locator.click", "Click"],
  ["locator.tap", "Tap"],
  ["locator.swipe", "Swipe"],
  ["locator.fill", "Fill field"],
  ["locator.press", "Press key"],
  ["locator.isVisible", "Read visibility"],
  ["locator.hover", "Hover"],
  ["desktop.keyboard.press", "Press key"],
  ["desktop.keyboard.type", "Type text"],
  ["expect.toBeVisible", "Check visibility"],
  ["expect.toBeHidden", "Check hidden state"],
  ["expect.toBeEnabled", "Check enabled state"],
  ["expect.toBeDisabled", "Check disabled state"],
  ["expect.toHaveValue", "Check field value"],
  ["expect.toHaveText", "Check text"],
  ["expect.toContainText", "Check text"],
]);

// Only test.step names are intended as human-readable headings. Never fall back
// to a locator's label, which may contain a prompt, selector or entered value.
export function stepHeading(name: string) {
  const label = name.trim();
  if (
    !label ||
    label.length > 256 ||
    /[\r\n/\\]|\b(?:getBy\w*|locator|expect|\w+\.\w+)\s*\(|\b(?:Bearer|Basic|Cookie|Authorization|password|token|secret|api[_-]?key)\s*[:= ]/i.test(
      label,
    )
  )
    return "Named step";
  return redactText(label);
}

function stepStatus(step: TraceStep): Step["status"] {
  if (step.status === "ok") return "passed";
  if (step.status === "error") return "failed";
  // Older imports retained skipped and interrupted statuses only in the log.
  if (step.log && step.log.length <= 8192) {
    try {
      if (JSON.parse(step.log)?.status === "skipped") return "skipped";
    } catch {
      // A missing or unreadable outcome never proves success.
    }
  }
  return "incomplete";
}

function timing(durationMs: number | undefined) {
  return durationMs !== undefined && Number.isFinite(durationMs) && durationMs >= 0
    ? { durationMs }
    : {};
}

const namedPrefix = "test.step · ";

function actionLabel(api: string): Action["label"] {
  return actions.get(api) ?? (api.startsWith("expect.") ? "Check" : "Action");
}

function parentOfAction(step: TraceStep, api: string): string | undefined {
  if (!step.log || step.log.length > 8192) return;
  try {
    const metadata = JSON.parse(step.log);
    if (metadata?.api === api && typeof metadata.parentStepId === "string")
      return metadata.parentStepId;
  } catch {
    // Never infer a parent from proximity, labels, or older free-form logs.
  }
  return;
}

function attachDetails(
  run: Evidence,
  displayed: Map<string, Step>,
  named: boolean,
  actionBudget: number,
  legacyParents?: ReadonlyMap<string, string>,
) {
  if (!displayed.size || (!named && !run.frames?.length)) return;
  const retained = new Map<string, string>();
  for (const frame of run.frames ?? []) {
    if (
      frame.stepId &&
      frame.mime === "image/png" &&
      frame.width &&
      frame.height &&
      /^frames\/[a-f0-9]{64}\.png$/.test(frame.path)
    )
      retained.set(frame.path, frame.stepId);
  }
  // A screenshot is owned by the action that produced it. It may illustrate
  // its named parent, but never a neighboring action, retry or similarly named
  // checkpoint. Repeated captures in one step use the last retained PNG.
  const seen = new Set<string>();
  const ambiguous = new Set<string>();
  const starts = new Map<string, number>();
  for (const step of run.steps) {
    if ((step.attempt ?? 1) !== run.attempts) continue;
    if (seen.has(step.id)) {
      displayed.delete(step.id);
      ambiguous.add(step.id);
    }
    seen.add(step.id);
    if (displayed.has(step.id) && step.startedAt && Number.isFinite(step.startedAt))
      starts.set(step.id, step.startedAt);
  }
  for (const step of run.steps) {
    if ((step.attempt ?? 1) !== run.attempts || ambiguous.has(step.id)) continue;
    const api = step.title.split(" · ", 1)[0]!;
    const parentId =
      named && api !== "test.step"
        ? (parentOfAction(step, api) ?? legacyParents?.get(step.id))
        : undefined;
    const parent = parentId ? displayed.get(parentId) : undefined;
    if (parent) {
      if (actionBudget <= 0 || (parent.actions?.length ?? 0) >= maxE2EActionsPerStep)
        parent.actionsTruncated = true;
      else {
        const start = starts.get(parentId!);
        const offset =
          start !== undefined && step.startedAt !== undefined ? step.startedAt - start : NaN;
        (parent.actions ??= []).push({
          ...(Number.isFinite(offset) &&
            offset >= 0 &&
            offset <= (parent.durationMs ?? 0) && { offsetMs: offset }),
          label: actionLabel(api),
          status: stepStatus(step),
          ...timing(step.durationMs),
        });
        actionBudget--;
      }
    }
    const target =
      displayed.get(step.id) ??
      (api === "app.screenshot" && step.kind === "Capture" ? parent : undefined);
    if (!target) continue;
    for (const frame of step.frames) {
      if (frame.stepId === step.id && retained.get(frame.path) === step.id)
        target.frameFile = frame.path.slice("frames/".length);
    }
  }
}

// e2e-run-projection persists steps in execution order, including retries and
// low-level actions nested in test.step. Mixing both would double-count time.
export function casePath(
  run: Evidence,
  budget: number,
  actionBudget = maxE2EActionsPerExecution,
  legacyParents?: ReadonlyMap<string, string>,
): Path {
  const final = (step: TraceStep) => (step.attempt ?? 1) === run.attempts;
  const named = run.steps.some((step) => final(step) && step.title.startsWith(namedPrefix));
  const limit = Math.min(maxE2EStepsPerCase, budget);
  const steps: Step[] = [];
  const displayed = new Map<string, Step>();
  const path: Path = { ...timing(run.durationMs), stepsKind: named ? "named" : "actions", steps };
  for (const step of run.steps) {
    if (!final(step) || (named && !step.title.startsWith(namedPrefix))) continue;
    if (steps.length >= limit) {
      path.stepsTruncated = true;
      break;
    }
    const api = step.title.split(" · ", 1)[0]!;
    const label = named ? stepHeading(step.title.slice(namedPrefix.length)) : actionLabel(api);
    const row = {
      ...(step.startedAt && Number.isSafeInteger(step.startedAt) && step.startedAt > 1e12
        ? { startedAt: step.startedAt }
        : {}),
      label,
      status: stepStatus(step),
      ...timing(step.durationMs),
    };
    steps.push(row);
    displayed.set(step.id, row);
  }
  attachDetails(run, displayed, named, actionBudget, legacyParents);
  return path;
}
