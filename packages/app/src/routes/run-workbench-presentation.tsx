import { ArrowLeft, Camera, Circle, Clock, Hand, Keyboard, MoveUpRight } from "lucide-react";
import type { ProductRunReportOverview } from "../data/run-product-service";

export type RunPanel =
  | "steps"
  | "captures"
  | "performance"
  | "details"
  | "video"
  | "logs"
  | "network";

export function initialRunPanel(report: ProductRunReportOverview): RunPanel {
  if (report.captureReview?.items.length) return "captures";
  if (
    report.timeline.some((item) => item.framePaths?.length) ||
    report.stepEvidence?.some((item) => item.evidence.framePaths.length) ||
    !report.evidence.some(
      (section) => section.id === "screenshot" && section.items.some((item) => item.media),
    )
  )
    return "steps";
  return "captures";
}

export function timelineStateLabel(
  state: ProductRunReportOverview["timeline"][number]["state"],
): string {
  if (state === "passed") return "Passed";
  if (state === "failed") return "Failed";
  if (state === "blocked") return "Blocked";
  if (state === "recovered") return "Recovered";
  if (state === "running") return "In progress";
  return "Not reached";
}

export function StepActionIcon({ title }: { title: string }) {
  const Icon = /^tap\b/i.test(title)
    ? Hand
    : /^back\b/i.test(title)
      ? ArrowLeft
      : /^observe\b/i.test(title)
        ? Camera
        : /^(wait|pause)\b/i.test(title)
          ? Clock
          : /^(type|input)\b/i.test(title)
            ? Keyboard
            : /^swipe\b/i.test(title)
              ? MoveUpRight
              : Circle;
  return <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />;
}

export function StepReportDetails({
  step,
}: {
  step: ProductRunReportOverview["timeline"][number];
}) {
  return (
    <dl className="grid gap-5 px-5 py-4">
      <div>
        <dt className="text-xs font-medium text-muted-foreground">Expected</dt>
        <dd className="mt-1 text-sm leading-6">{step.expected}</dd>
      </div>
      <div>
        <dt className="text-xs font-medium text-muted-foreground">Observed</dt>
        <dd className="mt-1 text-sm leading-6">
          {step.observed?.trim() || "No observation was retained for this check."}
        </dd>
      </div>
      {step.state === "failed" && step.log?.trim() && step.log !== step.observed ? (
        <div>
          <dt className="text-xs font-medium text-muted-foreground">Failure details</dt>
          <dd className="mt-1 whitespace-pre-wrap text-sm leading-6">{step.log}</dd>
        </div>
      ) : null}
    </dl>
  );
}
