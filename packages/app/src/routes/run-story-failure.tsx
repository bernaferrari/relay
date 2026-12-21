/** @jsxImportSource react */
import { Link } from "@tanstack/react-router";
import { Button } from "@relay/ui-react/components/button";
import { CircleAlert, CircleX, Eye, Settings, Wrench } from "lucide-react";
import type { StoryAction, StoryStep } from "../data/run-story";
import type { ProductRunReportOverview } from "../data/run-report-model";
import { storyFailureNextAction } from "../data/run-story-failure-cause";
import { plainRunReason } from "@relay/protocol";

export function RunStoryFailure({
  step,
  action,
  stepNumber,
  stepCount = 2,
  testId,
  report,
  onInspectEvidence,
}: {
  step: StoryStep;
  action?: StoryAction;
  stepNumber: number;
  /** With a single step group, a step number adds nothing the list doesn't show. */
  stepCount?: number;
  /** Present only when the failed step belongs to this editable saved Test. */
  testId?: string;
  report: Pick<
    ProductRunReportOverview,
    "outcome" | "failureCategory" | "cause" | "category" | "technicalCause"
  >;
  onInspectEvidence(): void;
}) {
  const nextAction = storyFailureNextAction(report);
  // Say why in a sentence, right here; the raw message stays one click away.
  // "Could not run" is about Relay or the device, not the app: tell that story,
  // so the card never contradicts the outcome pill above it.
  const couldNotRun = report.outcome === "harness-failure";
  const rawCause = report.technicalCause ?? report.cause;
  const rawReason = couldNotRun
    ? (plainRunReason(rawCause) ?? action?.failure?.summary ?? plainRunReason(action?.detail))
    : (action?.failure?.summary ?? plainRunReason(action?.detail) ?? plainRunReason(report.cause));
  // Engine messages can arrive lowercase ("navigating to…"); present them as sentences.
  const reason = rawReason ? rawReason.charAt(0).toUpperCase() + rawReason.slice(1) : rawReason;
  const inspect = nextAction === "inspect" || !testId;
  const productOverlap = inspect && action?.failure?.kind === "layout-overlap";
  const screenCheck = action?.kind === "verify" && action.label.startsWith("On ");
  const numbered = stepCount > 1;
  // "Could not run" wears the same amber as its pill: a setup problem, not a red verdict.
  const Mark = couldNotRun ? CircleAlert : CircleX;
  return (
    <div
      data-tone={couldNotRun ? "warning" : "destructive"}
      className={`grid gap-2 rounded-lg border p-3 ${couldNotRun ? "border-warning/40 bg-warning/10" : "border-destructive/30 bg-destructive/5"}`}
    >
      <div className="flex items-start gap-2 text-sm">
        <Mark
          className={`mt-0.5 size-4 shrink-0 ${couldNotRun ? "text-warning-foreground" : "text-destructive"}`}
          aria-hidden="true"
        />
        <div className="grid min-w-0 gap-0.5">
          {couldNotRun ? (
            <>
              {/* Where it stopped, why, and what that means — nothing repeated. */}
              <p className="font-semibold">
                {numbered
                  ? `Stopped at step ${stepNumber}${action ? ` · ${action.label}` : ""}`
                  : `Stopped at ${action ? `“${action.label}”` : step.title}`}
              </p>
              {reason ? (
                <p className="text-foreground/80 wrap-anywhere">
                  <ReasonText text={reason} />
                </p>
              ) : null}
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                {report.category ? `${report.category} problem` : "Relay or the device stopped"} —
                not a verdict on your app.
              </p>
              <p className="text-sm">
                {report.category === "Browser connection" ||
                /ERR_CONNECTION_REFUSED|ECONNREFUSED|nothing answered/iu.test(rawCause ?? "")
                  ? "Start the website, check its address in your browser, then run again."
                  : nextAction === "edit"
                    ? "Check the selected element and the screen before this step."
                    : "Check the device connection and run setup, then try again."}
              </p>
            </>
          ) : (
            <>
              {/* Name the action that failed; the step it belongs to is context. */}
              <p className="font-semibold">
                {action?.kind === "check" && action.expected
                  ? "Text check failed"
                  : screenCheck
                    ? "Screen check failed"
                    : `${action?.label ?? step.title} failed`}
              </p>
              {screenCheck ? (
                <p className="text-xs text-muted-foreground">
                  Relay automatically checks the recorded screen before continuing.
                </p>
              ) : null}
              {numbered ? (
                <p className="text-xs text-muted-foreground">
                  Step {stepNumber}
                  {action && action.label !== step.title ? ` · ${step.title}` : ""}
                </p>
              ) : null}
              {action?.expected && action.state === "failed" ? (
                <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
                  <dt className="text-muted-foreground">Expected</dt>
                  <dd>{action.expected}</dd>
                  <dt className="text-muted-foreground">Saw</dt>
                  <dd>
                    {action.observed ?? action.detail ?? "Nothing was recorded for this check."}
                  </dd>
                </dl>
              ) : reason ? (
                <p className="mt-1 text-foreground/80">
                  <ReasonText text={reason} />
                </p>
              ) : null}
            </>
          )}
        </div>
      </div>
      {(couldNotRun ? rawCause : action?.failure?.technicalDetail) ? (
        <details className="pl-6 text-xs text-muted-foreground">
          <summary className="w-fit cursor-pointer rounded-sm py-1 focus-visible:outline-2 focus-visible:outline-ring">
            Technical details
          </summary>
          <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words font-mono">
            {couldNotRun ? rawCause : action?.failure?.technicalDetail}
          </pre>
        </details>
      ) : null}
      <div className="flex flex-wrap gap-2 pl-6">
        {inspect ? (
          <Button size="sm" variant="outline" onClick={onInspectEvidence}>
            <Eye aria-hidden="true" /> {couldNotRun ? "Inspect recording" : "See where it failed"}
          </Button>
        ) : nextAction === "setup" && testId ? (
          <Button
            nativeButton={false}
            size="sm"
            variant="outline"

            render={<Link to="/tests/$testId" params={{ testId }} search={{ setup: "run" }} />}
          >
            <Settings aria-hidden="true" /> Check run setup
          </Button>
        ) : null}
        {testId ? (
          <Button
            nativeButton={false}
            size="sm"
            variant="outline"

            render={<Link to="/tests/$testId" params={{ testId }} search={{ step: step.id }} />}
          >
            {productOverlap ? <Eye aria-hidden="true" /> : <Wrench aria-hidden="true" />}
            {productOverlap ? "View check" : "Edit step"}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/** A reason that names a URL keeps the address whole on its own line, in monospace. */
export function ReasonText({ text }: { text: string }) {
  const match = /^(.*?)\s*(https?:\/\/[^\s]+?)([.,;:]?)(?:\s+(.*))?$/s.exec(text);
  if (!match) return text;
  const [, before, url, , after] = match;
  return (
    <>
      {before}
      <code
        title={url}
        className="my-0.5 block w-fit max-w-full truncate rounded-sm bg-background/70 px-1.5 py-0.5 font-mono text-xs text-foreground"
      >
        {url}
      </code>
      {after}
    </>
  );
}
