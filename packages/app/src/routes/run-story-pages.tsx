import { videoSteps } from "../data/run-report-media";
import { RunTestLink } from "./run-test-link";
import { Tabs } from "@relay/ui-react/components/tabs";
import { RunViewTabs } from "../components/run-view-tabs";
/** @jsxImportSource react */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Button } from "@relay/ui-react/components/button";
import { Eye, EyeOff, LoaderCircle, PauseCircle, Play, Smartphone, Square } from "lucide-react";
import {
  isVerificationPhoneAlias,
  type CaptureReviewAction,
  type CaptureReviewItem,
} from "@relay/protocol";
import type { ProductRunReportOverview } from "../data/run-report-model";
import type { RunProductService } from "../data/run-product-service";
import { runQueryKeys } from "../data/run-queries";
import { catalogQueryKeys } from "../data/catalog-queries";
import { formatDuration, storyFromJob, storyFromReport } from "../data/run-story";
import { RunStoryView, type RunStoryStatus } from "./run-story";
import { RunComparison } from "./run-comparison";
import { CopyForAgent } from "../components/copy-for-agent";
import { RunStoryFailure } from "./run-story-failure";
import { LiveNativeRunPreview } from "./live-native-run-preview";
import type { ProductRunState } from "../data/run-product-service";
import { buildRunScreenJourney } from "../data/run-screen-journey";
import { RunScreenJourney } from "./run-screen-journey";

function savedStatus(report: ProductRunReportOverview): RunStoryStatus {
  if (report.outcome === "cancelled") return "cancelled";
  if (report.outcome === "harness-failure") return "blocked";
  if (report.outcome === "uncertain") return "review";
  if (report.outcome && report.outcome !== "passed") return "failed";
  if (report.captureReview?.items.some((item) => item.status === "issue")) return "failed";
  return "passed";
}

/** A finished Run: what happened, step by step, next to the screen. */
export function SavedRunStory({
  header,
  report,
  testId,
  runService,
  onViewChange,
  onInspectFailure,
  extraActions,
  summary,
  notice,
}: {
  header?: React.ReactNode;
  report: ProductRunReportOverview;
  testId?: string;
  runService: RunProductService;
  onViewChange(view: string): void;
  onInspectFailure?(traceStepId?: string): void;
  extraActions?: React.ReactNode;
  summary?: React.ReactNode;
  notice?: React.ReactNode;
}) {
  const queryClient = useQueryClient();
  const test = useQuery({
    queryKey: runQueryKeys.test(testId ?? "none"),
    queryFn: () => runService.getTest(testId!),
    enabled: Boolean(testId),
    staleTime: 60_000,
    retry: false,
  });
  const stepTitles: Record<string, string> = {};
  const visit = (
    steps:
      | readonly { id: string; intent: string; label?: string; children?: readonly unknown[] }[]
      | undefined,
  ) => {
    for (const step of steps ?? []) {
      stepTitles[step.id] = step.label?.trim() || step.intent;
      visit(step.children as typeof steps);
    }
  };
  visit(test.data?.steps);
  const steps = storyFromReport({
    ...(report.codeExecution ? { unjoinedTitle: "Test steps" } : {}),
    timeline: report.traceSteps?.length ? report.traceSteps : report.timeline,
    ...(report.stepEvidence ? { stepEvidence: report.stepEvidence } : {}),
    stepTitles,
  });
  // Older reports carry screenshots only as inline evidence; show those too.
  const inline = new Map<string, string>();
  const evidenceShots = report.evidence
    .filter((section) => section.id === "screenshot")
    .flatMap((section) => section.items)
    .filter((item) => item.media?.src);
  for (const item of evidenceShots) {
    inline.set(`evidence:${item.id}`, item.media!.src);
    // Frame ids and evidence ids are the same path when the report embeds frames.
    if (!item.media!.load && /^(?:data:image\/|blob:|\/(?!\/))/u.test(item.media!.src))
      inline.set(item.id, item.media!.src);
  }
  if (
    evidenceShots.length &&
    !steps.some((step) => step.actions.some((action) => action.framePath))
  ) {
    steps.push({
      id: "screenshots",
      title: "Screenshots",
      state: "passed",
      actions: evidenceShots.map((item) => ({
        id: `evidence:${item.id}`,
        kind: "screenshot" as const,
        label: item.title,
        state: "passed" as const,
        framePath: `evidence:${item.id}`,
      })),
    });
  }
  const visibleActionIds = new Set(
    steps.flatMap((step) => step.actions.map((action) => action.id)),
  );
  const captures = report.captureReview?.items ?? [];
  const pending = captures.filter((item) => item.status === "pending").length;
  // Show the failed step with its check or repair action.
  const failedIndex = steps.findIndex((step) => step.state === "failed");
  const failedStep = failedIndex >= 0 ? steps[failedIndex] : undefined;
  const failedAction = failedStep?.actions.find((action) => action.state === "failed");
  const fixable = Boolean(testId && failedStep && stepTitles[failedStep.id]);
  const investigate = ["failed", "blocked", "review"].includes(savedStatus(report));
  const history = useQuery({
    queryKey: ["catalog", "prior-runs", testId, report.runId],
    queryFn: () => runService.listTestRuns!(testId!),
    enabled: Boolean(investigate && testId && runService.listTestRuns),
    retry: false,
    staleTime: 30000,
  });
  const current = history.data?.find((run) => run.id === report.runId);
  const priorPass =
    current &&
    history.data
      ?.filter(
        (run) =>
          run.testId === current.testId &&
          run.appMapId === current.appMapId &&
          run.targetName === current.targetName &&
          run.outcome === "passed" &&
          !run.captureSummary?.issue &&
          (run.finishedAt ?? run.queuedAt) < current.queuedAt,
      )
      .sort((a, b) => (b.finishedAt ?? b.queuedAt) - (a.finishedAt ?? a.queuedAt))[0];
  const failureCard = failedStep ? (
    <RunStoryFailure
      step={failedStep}
      action={failedAction}
      stepNumber={failedIndex + 1}
      stepCount={steps.length}
      report={report}
      onInspectEvidence={() =>
        onInspectFailure ? onInspectFailure(failedAction?.id) : onViewChange("steps")
      }
      {...(fixable ? { testId: testId! } : {})}
    />
  ) : null;
  const review = async (item: CaptureReviewItem, action: CaptureReviewAction) => {
    await runService.reviewCapture?.({
      runId: report.runId,
      captureId: item.captureId,
      action,
      ...(item.imageSha256 ? { imageSha256: item.imageSha256 } : {}),
      ...(item.reviewVersion !== undefined ? { expectedReviewVersion: item.reviewVersion } : {}),
    });
    void queryClient.invalidateQueries({ queryKey: catalogQueryKeys.runs });
    void queryClient.invalidateQueries({ queryKey: ["review", "inbox"] });
    await queryClient.invalidateQueries({ queryKey: runQueryKeys.report(report.runId) });
  };
  return (
    <RunStoryView
      header={header}
      navigation={
        <Tabs value="story" onValueChange={onViewChange} className="shrink-0 gap-0">
          <RunViewTabs report={report} value="story" onSelect={onViewChange} />
        </Tabs>
      }
      runId={report.runId}
      status={savedStatus(report)}
      title={report.title}
      meta={[report.targetName, formatDuration(report.durationMs)]}
      steps={steps}
      captures={captures}
      {...(report.video
        ? {
            video: {
              media: report.video,
              steps: videoSteps(
                report.traceSteps?.length ? report.traceSteps : report.timeline,
                report.video.clock,
              ).filter((item) => visibleActionIds.has(item.id)),
              diagnostics: report.diagnostics,
            },
          }
        : {})}
      frameSource={(path) => inline.get(path)}
      {...(runService.loadFrame
        ? { loadFrame: (path: string) => runService.loadFrame!(report.runId, path) }
        : {})}
      {...(runService.reviewCapture ? { onReview: review } : {})}
      crumbs={<RunTestLink testId={testId} />}
      {...(summary ? { summary } : {})}
      {...(notice || failureCard || investigate
        ? {
            notice: (
              <>
                {failureCard}
                {investigate ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <CopyForAgent key={report.runId} report={report} testId={testId} />
                    {priorPass ? (
                      <RunComparison
                        key={priorPass.id}
                        previous={priorPass.id}
                        report={report}
                        service={runService}
                      />
                    ) : null}
                    {priorPass ? (
                      <Link
                        to="/runs/$runId"
                        params={{ runId: priorPass.id }}
                        className="text-xs underline underline-offset-4"
                      >
                        Previous pass ·{" "}
                        {new Date(priorPass.finishedAt ?? priorPass.queuedAt).toLocaleString()}
                      </Link>
                    ) : null}
                  </div>
                ) : null}
                {notice}
              </>
            ),
          }
        : {})}
      actions={
        <>
          {extraActions ??
            (testId ? (
              <Button
                nativeButton={false}
                size="sm"
                render={<Link to="/tests/$testId" params={{ testId }} search={{ setup: "run" }} />}
              >
                <Play aria-hidden="true" /> Run again
              </Button>
            ) : null)}
          {pending ? (
            <Button nativeButton={false} size="sm" variant="outline" render={<Link to="/review" />}>
              <Eye aria-hidden="true" /> Review {pending}
            </Button>
          ) : null}
        </>
      }
    />
  );
}

/** A waitingFor object can outlive the pause by one poll. Only a paused
 * job can offer a resume action, and only the server may clear the pause. */
function pauseDetails(value: unknown) {
  if (!value || typeof value !== "object" || !("kind" in value) || value.kind !== "human")
    return undefined;
  const wait = value as Record<string, unknown>;
  const since = typeof wait.since === "number" ? wait.since : undefined;
  return {
    since,
    verificationPhone: isVerificationPhoneAlias(wait.verificationPhone)
      ? wait.verificationPhone
      : undefined,
    hidePreview: wait.verificationPhone !== undefined,
    message: typeof wait.message === "string" ? wait.message.trim() : undefined,
    label: typeof wait.resumeLabel === "string" ? wait.resumeLabel.trim() : undefined,
    deadline:
      since !== undefined && typeof wait.timeoutMs === "number" && wait.timeoutMs > 0
        ? since + wait.timeoutMs
        : undefined,
  };
}

// An automatic challenge stays running. Hide all previews even when a
// mismatched server omits the alias, and never display raw challenge details.
function labSmsStatus(value: unknown) {
  if (!value || typeof value !== "object" || !("kind" in value) || value.kind !== "lab-sms")
    return undefined;
  return "verificationPhone" in value && isVerificationPhoneAlias(value.verificationPhone)
    ? `Verifying lab SMS · ${value.verificationPhone}`
    : "Verifying lab SMS";
}

function PausedRunControls({
  wait,
  checkedAt,
  cancelling,
  onCancel,
  onResume,
}: {
  wait: ReturnType<typeof pauseDetails>;
  checkedAt: number;
  cancelling?: boolean;
  onCancel?(): void;
  onResume?(): Promise<void>;
}) {
  const resume = useMutation({ mutationFn: onResume, retry: false });
  const remaining = wait?.deadline ? Math.ceil((wait.deadline - checkedAt) / 1000) : undefined;
  const expired = remaining !== undefined && remaining <= 0;
  return (
    <div className="grid min-w-0 gap-2 text-sm">
      <div role="status" className="grid gap-1">
        <p className="flex items-center gap-2 font-medium">
          <PauseCircle className="size-4 text-warning-foreground" aria-hidden="true" />
          {wait ? "Waiting for you" : "Run paused"}
        </p>
        {wait?.verificationPhone ? (
          <p className="flex min-w-0 items-center gap-1.5 text-sm">
            <Smartphone aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            Test phone{" "}
            <strong className="min-w-0 wrap-anywhere font-semibold">
              {wait.verificationPhone}
            </strong>
          </p>
        ) : null}
        {wait?.message ? (
          <p className="max-h-28 overflow-auto wrap-anywhere text-muted-foreground">
            {wait.message}
          </p>
        ) : null}
        {wait?.verificationPhone ? (
          <p className="text-muted-foreground">
            Use the code directly in the app. Resume only after you’re signed in.
          </p>
        ) : null}
      </div>
      {remaining !== undefined ? (
        <p className="text-xs text-muted-foreground tabular-nums">
          {expired ? "Checking the run status…" : `${remaining}s to resume`}
        </p>
      ) : null}
      {resume.isError ? (
        <p role="alert" className="text-xs text-destructive">
          Couldn’t confirm resume. Check the connection and the current screen before trying again.
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {onResume ? (
          <Button
            size="sm"
            className="h-auto min-h-8 max-w-full whitespace-normal wrap-anywhere"
            onClick={() => resume.mutate()}
            disabled={resume.isPending || cancelling || expired}
          >
            <Play aria-hidden="true" />
            {resume.isPending ? "Resuming…" : wait?.label || "Resume"}
          </Button>
        ) : null}
        {onCancel ? (
          <Button
            size="sm"
            variant="outline"
            onClick={onCancel}
            disabled={cancelling || resume.isPending}
          >
            <Square aria-hidden="true" /> {cancelling ? "Stopping…" : "Stop"}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/** A Run in progress: steps stream in, the screen follows the newest frame. */
export function LiveRunStory({
  jobId,
  paused: snapshotPaused,
  title,
  targetName,
  target,
  embedded = false,
  runService,
  onCancel,
  cancelling,
}: {
  jobId: string;
  paused?: boolean;
  title: string;
  targetName?: string;
  target?: NonNullable<ProductRunState["snapshot"]>["target"];
  embedded?: boolean;
  runService: RunProductService;
  onCancel?(): void;
  cancelling?: boolean;
}) {
  const job = useQuery({
    queryKey: ["run", "live-job", jobId],
    queryFn: () => runService.liveJob!(jobId),
    enabled: typeof runService.liveJob === "function",
    refetchInterval: 1_000,
    staleTime: 0,
  });
  const labStatus = labSmsStatus(job.data?.waitingFor);
  const paused = !labStatus && (job.data ? job.data.status === "paused" : snapshotPaused);
  const wait = paused ? pauseDetails(job.data?.waitingFor) : undefined;
  const phoneVerification = Boolean(wait?.hidePreview || labStatus);
  const statusUnknown = typeof runService.liveJob === "function" && (!job.data || job.isError);
  const jobTitle = typeof job.data?.title === "string" ? job.data.title.trim() : "";
  const activeTitle = jobTitle || title;
  const story = storyFromJob(job.data ?? {});
  const startedAt = typeof job.data?.startedAt === "number" ? job.data.startedAt : undefined;
  return (
    <RunStoryView
      status={paused ? "paused" : "running"}
      embedded={embedded}
      runId={jobId}
      title={
        /^Run test-(?:authoring-)?[0-9a-f-]{36}$/iu.test(activeTitle) ? "Test run" : activeTitle
      }
      meta={[targetName, startedAt ? formatDuration(Date.now() - startedAt) : undefined]}
      steps={story.steps}
      outlineHeader={
        <RunScreenJourney paused={paused} journey={buildRunScreenJourney(job.data ?? {})} />
      }
      previewPlaceholder={
        phoneVerification || statusUnknown ? (
          <div className="grid h-full min-h-0 content-center justify-items-center gap-2 bg-stage p-5 text-center text-sm text-muted-foreground">
            <EyeOff className="size-5" aria-hidden="true" />
            {phoneVerification
              ? "Preview hidden during phone verification"
              : "Preview hidden until the run status is available"}
          </div>
        ) : undefined
      }
      {...(target && (target.platform === "android" || target.platform === "ios")
        ? {
            livePreview: (fallback: React.ReactNode) => (
              <LiveNativeRunPreview
                target={target as { platform: "android" | "ios"; targetId: string }}
                {...(targetName ? { targetName } : {})}
                fallback={fallback}
              />
            ),
          }
        : {})}
      {...(story.latestFrame ? { latestFrame: story.latestFrame } : {})}
      {...(runService.loadLiveFrame
        ? { loadFrame: (path: string) => runService.loadLiveFrame!(jobId, path) }
        : {})}
      footer={
        paused ? (
          <PausedRunControls
            key={wait?.since ?? jobId}
            wait={wait}
            checkedAt={job.dataUpdatedAt}
            cancelling={cancelling}
            onCancel={onCancel}
            onResume={
              runService.resumeJob && job.data?.status === "paused" && !job.isError
                ? async () => {
                    try {
                      await runService.resumeJob!(jobId);
                    } finally {
                      await job.refetch();
                    }
                  }
                : undefined
            }
          />
        ) : (
          <div className="flex items-center justify-between gap-3">
            <span
              role="status"
              className="flex min-w-0 items-center gap-2 text-sm wrap-anywhere text-muted-foreground"
            >
              <LoaderCircle
                className="size-4 shrink-0 animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
              {job.isError || (job.isFetched && !job.data)
                ? "Live steps unavailable"
                : (labStatus ?? "Running")}
            </span>
            {onCancel ? (
              <Button size="sm" variant="outline" onClick={onCancel} disabled={cancelling}>
                <Square aria-hidden="true" /> {cancelling ? "Stopping…" : "Stop"}
              </Button>
            ) : null}
          </div>
        )
      }
    />
  );
}
