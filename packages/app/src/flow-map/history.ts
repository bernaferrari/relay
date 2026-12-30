import {
  aggregate,
  attention,
  duration,
  statusNames,
  type FlowCase,
  type EvidenceSummary,
  type FlowStatus,
  type FlowStep,
} from "./model";

export type ResultSummary = EvidenceSummary & Pick<FlowCase, "status" | "durationMs">;
export interface MapRun extends ResultSummary {
  availableCaptures?: number;
  launchMode?: "standard" | "background" | "screenshots" | "trace";
  id: string;
  startedAt: number;
  results: Map<string, ResultSummary>;
}

export type History = {
  runs: MapRun[];
  benchmark?: string;
  quarantine?: import("@relay/protocol").E2EProject["quarantine"];
  current?: string;
  overview: string;
  select: (id?: string) => void;
  read: (id: string) => Promise<FlowCase[]>;
  loadMovie?: (executionId: string, caseId: string, signal: AbortSignal) => Promise<Blob>;
  loadFrame?: (uri: string) => Promise<Blob>;
  busy?: boolean;
  loading?: boolean;
};
export type ReviewTarget = { caseId: string; runId: string; step?: number };

const compactDate = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
});
export function dateLabel(run: MapRun) {
  return compactDate.format(run.startedAt);
}
export function runMode(run: MapRun) {
  if (run.launchMode === "trace") return "Diagnostic recording";
  if (run.launchMode === "background") return "Background";
  if (run.launchMode === "screenshots") return "Step screenshots";
  return "";
}

export function runLabel(run: MapRun, summary: ResultSummary = run) {
  return [dateLabel(run), runMode(run), statusNames[summary.status], duration(summary.durationMs)]
    .filter(Boolean)
    .join(" · ");
}

export type OfflineRun = {
  launchMode?: MapRun["launchMode"];
  id: string;
  startedAt: number;
  durationMs: number;
  status: string;
  cases: FlowCase[];
};
export function summarize(run: OfflineRun): MapRun {
  const { id, startedAt, durationMs } = run;
  const status =
    run.status === "interrupted"
      ? "incomplete"
      : run.status === "error" || run.status === "failed"
        ? "failed"
        : aggregate(run.cases.map((c) => c.status));
  const availableCaptures = run.cases.reduce(
    (total, c) => total + c.steps.filter((s) => !!s.frame).length,
    0,
  );
  return {
    id,
    startedAt,
    durationMs,
    status,
    availableCaptures,
    ...(run.launchMode && { launchMode: run.launchMode }),
    results: new Map(run.cases.map((c) => [c.id, c])),
  };
}

// Preserve the complete inventory while scrubbing evidence outside the chosen run.
export function selectReport(inventory: FlowCase[], report?: OfflineRun): FlowCase[] {
  if (!report) return inventory;
  const selected = new Map(report.cases.map((c) => [c.id, c]));
  return inventory.map(
    (c) =>
      selected.get(c.id) ?? {
        id: c.id,
        title: c.title,
        group: c.group,
        target: c.target,
        status: "planned" as const,
        steps: c.steps.map(({ key, from, to, label, check }) => ({
          key,
          from,
          to,
          label,
          check,
          status: "planned" as const,
        })),
      },
  );
}

export function initialTarget(
  runs: MapRun[],
  cases: FlowCase[],
  current?: string,
  preferred?: string,
  step?: number,
): ReviewTarget | undefined {
  const ids = new Set(cases.map((c) => c.id));
  const selected = runs.find((r) => r.id === current);
  if (preferred && ids.has(preferred)) {
    const run = selected?.results.has(preferred)
      ? selected
      : runs.find((r) => r.results.has(preferred));
    if (run)
      return {
        runId: run.id,
        caseId: preferred,
        step: run === selected || !selected ? step : undefined,
      };
  }
  const first = selected?.results.size ? selected : runs.find((r) => r.results.size);
  if (!first) return;
  const known = [...first.results.keys()].filter((id) => ids.has(id));
  const id = known.find((id) => attention(first.results.get(id)!.status)) ?? known[0];
  if (id) return { runId: first.id, caseId: id };
}

export function contextDifferences(a: MapRun, b: MapRun, id: string) {
  const left = a.results.get(id),
    right = b.results.get(id);
  const reasons = [];
  if (a.launchMode !== b.launchMode) reasons.push("run mode");
  if (left?.build !== right?.build) reasons.push("app build");
  if (left?.platform !== right?.platform) reasons.push("system");
  if (left?.initialState !== right?.initialState) reasons.push("starting controls");
  return reasons;
}
export function previousSuccess(runs: MapRun[], target: ReviewTarget) {
  const selected = runs.find((r) => r.id === target.runId);
  if (!selected) return;
  return runs.find(
    (r) =>
      r.startedAt < selected.startedAt &&
      !contextDifferences(r, selected, target.caseId).length &&
      r.results.get(target.caseId)?.status === "passed",
  );
}

function identity(step: FlowStep) {
  return JSON.stringify([step.key, step.from, step.to, step.label, step.check]);
}

// Stop comparing at the first changed action. A later duplicate label or a
// similar destination cannot prove the two screenshots correspond.
export function sharedPrefix(item: FlowCase, other?: FlowCase) {
  if (!other || other.id !== item.id || other.target !== item.target) return 0;
  for (const [index, step] of item.steps.entries()) {
    const prior = other.steps[index];
    if (!prior || identity(step) !== identity(prior)) return index;
  }
  return item.steps.length;
}

export function focusStep(item: FlowCase, step?: number) {
  if (step !== undefined && item.steps[step]) return step;
  const failed = item.steps.findIndex((s) => attention(s.status));
  if (failed >= 0) return failed;
  const frame = item.steps.findIndex((s) => s.frame);
  if (frame >= 0) return frame;
  return item.steps.reduce(
    (best, s, i) => ((s.durationMs ?? 0) > (item.steps[best]?.durationMs ?? 0) ? i : best),
    0,
  );
}

export function compareTime(current?: number, previous?: number) {
  if (current === undefined || previous === undefined) return;
  return current === previous
    ? "No change"
    : duration(Math.abs(current - previous)) + (current < previous ? " faster" : " slower");
}

export function testStatus(status: string, complete?: FlowStatus): FlowStatus {
  switch (status) {
    case "interrupted":
    case "import-incomplete":
      return "incomplete";
    case "running":
    case "importing":
      return "running";
    case "passed":
    case "failed":
    case "skipped":
    case "cancelled":
    case "flaky":
      return status;
    case "error":
      return "failed";
    default:
      return complete ?? "planned";
  }
}
