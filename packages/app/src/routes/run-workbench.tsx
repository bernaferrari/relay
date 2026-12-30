import { RunStepList } from "./run-step-list";
import { runTimeline } from "./run-timeline";
import { RunPlaybackBar } from "./run-playback-bar";
import { useRunCaptureReview, type CaptureReviewProps } from "./use-run-capture-review";
import { RunViewTabs } from "../components/run-view-tabs";
import { TestWorkspace } from "../components/test-workspace";
import { RunFrameList } from "./run-frame-list";
import { ReferenceCompareLine } from "./reference-compare-dialog";
import { RunNetworkPanel } from "../components/run-network-panel";
import { RunLogPanel } from "../components/run-log-panel";
/** @jsxImportSource react */
import { RunPerformancePanel, performanceStepAt } from "../components/run-performance-panel";
import { RunVideoPanel } from "./run-video-panel";
import { StepMedia } from "./run-step-media";
import { ReportVideoInspector } from "../components/report-video-inspector";
import { Button } from "@relay/ui-react/components/button";
import { Tabs, TabsContent } from "@relay/ui-react/components/tabs";
import { ScrollArea } from "@relay/ui-react/components/scroll-area";
import { useEffect, useState, type ReactNode } from "react";
import { framePathsForTraceStep, type ProductRunReportOverview } from "../data/run-product-service";
import { CaptureReviewDecisions } from "./capture-review-decisions";
import { CaptureDetails } from "./run-capture-details";
import { CaptureReviewPanel } from "./run-capture-review-panel";
import {
  StepReportDetails,
  initialRunPanel,
  timelineStateLabel,
  type RunPanel,
} from "./run-workbench-presentation";

type Report = ProductRunReportOverview;

function UnlinkedRunEvidence({ report }: { report: Report }) {
  return (
    <section
      className="overflow-hidden rounded-xl border border-border bg-card"
      aria-label="Run workbench"
    >
      <header className="border-b border-border px-5 py-4">
        <h2 className="text-sm font-semibold">Available evidence</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          This Run has no saved step timeline. These artifacts belong to the Run; they cannot be
          attributed to a specific step.
        </p>
      </header>
      <StepMedia
        key={report.runId}
        frames={
          report.evidence
            .find((section) => section.id === "screenshot")
            ?.items.filter((item) => item.media) ?? []
        }
        unlinked
      />
      {report.video ? (
        <div className="border-t border-border p-5">
          {report.traceSteps?.length ? (
            <RunVideoPanel report={report} video={report.video} />
          ) : (
            <ReportVideoInspector video={report.video} diagnostics={report.diagnostics} />
          )}
        </div>
      ) : null}
      {report.evidence
        .filter((section) => section.id !== "screenshot" && section.items.length)
        .map((section) => (
          <section className="border-t border-border p-5" key={section.id}>
            <h3 className="text-sm font-semibold">{section.label}</h3>
            {section.summary ? (
              <p className="mt-1 text-sm text-muted-foreground">{section.summary}</p>
            ) : null}
            <ul className="mt-3 grid gap-3">
              {section.items.map((item) => (
                <li key={item.id} className="text-sm">
                  <p>{item.title}</p>
                  {item.detail ? <p className="mt-1 text-muted-foreground">{item.detail}</p> : null}
                </li>
              ))}
            </ul>
          </section>
        ))}
    </section>
  );
}

function runStepEvidence(report: Report, selectedStepIndex: number) {
  const step = report.timeline[selectedStepIndex] ?? report.timeline[0];
  const authoredFrames = framePathsForTraceStep(
    report.stepEvidence,
    step?.id ?? selectedStepIndex,
    step?.index,
  );
  const framePaths = new Set(authoredFrames.length ? authoredFrames : (step?.framePaths ?? []));
  const frames =
    report.evidence
      .find((section) => section.id === "screenshot")
      ?.items.filter((item) => framePaths.has(item.id) && item.media) ?? [];
  const beforeFrame = report.evidence
    .find((section) => section.id === "screenshot")
    ?.items.find((item) => item.id === step?.beforeFramePath && item.media);
  const actionFrames =
    beforeFrame && frames.length > 0
      ? [
          { ...beforeFrame, title: "Before action · previous saved frame" },
          ...frames.filter((item) => item.id !== beforeFrame.id),
        ]
      : frames;
  return { step, actionFrames };
}

function useStepPlayback({
  report,
  selectedStepIndex,
  onSelectStep,
  requestedPanel,
  view,
}: {
  report: Report;
  selectedStepIndex: number;
  onSelectStep(index: number): void;
  requestedPanel: RunPanel;
  view?: string;
}) {
  const [showSetup, setShowSetup] = useState(false);
  const timeline = runTimeline(report.timeline, selectedStepIndex, showSetup);
  function toggleSetup() {
    setShowSetup(!timeline.setupVisible);
    if (timeline.setupVisible && timeline.selectedIsSetup && timeline.firstNonSetup >= 0)
      onSelectStep(timeline.firstNonSetup);
  }
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    if (!playing || requestedPanel === "captures" || (view ?? requestedPanel) === "video") return;
    const timer = setTimeout(() => {
      if (selectedStepIndex >= report.timeline.length - 1) setPlaying(false);
      else onSelectStep(selectedStepIndex + 1);
    }, 1000);
    return () => clearTimeout(timer);
  }, [playing, selectedStepIndex, report.timeline.length, onSelectStep, requestedPanel, view]);
  function togglePlayback() {
    if (!playing && selectedStepIndex === report.timeline.length - 1) onSelectStep(0);
    setPlaying(!playing);
  }
  return { playing, pause: () => setPlaying(false), togglePlayback, timeline, toggleSetup };
}

export function RunWorkbench({
  report,
  selectedStepIndex,
  failureNotice,
  footer,
  onSelectStep,
  view,
  onViewChange,
  captureIndex,
  onCaptureChange,
  onReviewCapture,
}: CaptureReviewProps & {
  view?: string;
  onViewChange?(view: string): void;
  selectedStepIndex: number;
  failureNotice?: ReactNode;
  footer?: ReactNode;
  onSelectStep(index: number): void;
  renderEvidence?(section: Report["evidence"][number]): ReactNode;
}) {
  const [requestedPanel, setRequestedPanel] = useState<RunPanel>(() => initialRunPanel(report));
  const [previewSource, setPreviewSource] = useState<"steps" | "captures">(
    view === "steps" ? "steps" : report.captureReview?.items.length ? "captures" : "steps",
  );
  const setPanel = (value: typeof requestedPanel) => {
    if (value === "steps" || value === "captures") setPreviewSource(value);
    setRequestedPanel(value);
    onViewChange?.(value);
  };
  const captures = useRunCaptureReview({ report, captureIndex, onCaptureChange, onReviewCapture });
  const { playing, pause, togglePlayback, timeline, toggleSetup } = useStepPlayback({
    report,
    selectedStepIndex,
    onSelectStep,
    requestedPanel,
    view,
  });
  const logs = report.evidence.find((section) => section.id === "logs")?.items ?? [];
  const network = report.evidence.find((section) => section.id === "network");
  const { step, actionFrames } = runStepEvidence(report, selectedStepIndex);
  const hasChecks = Boolean(step?.expected?.trim());
  const requestedView = [
    "steps",
    "captures",
    "performance",
    "details",
    "video",
    "logs",
    "network",
  ].includes(view ?? "")
    ? (view as typeof requestedPanel)
    : requestedPanel;
  const panel = requestedView === "details" && !hasChecks ? "steps" : requestedView;
  const showingCapture =
    panel === "captures" ||
    (panel !== "steps" && panel !== "performance" && previewSource === "captures");
  const reviewItemForFrame = (frameId?: string) => {
    const matches = frameId
      ? captures.reviewItems.filter(
          (item) => item.framePath === frameId && item.status !== "missing",
        )
      : [];
    return showingCapture && captures.selectedReview && matches.includes(captures.selectedReview)
      ? captures.selectedReview
      : matches.length === 1
        ? matches[0]
        : undefined;
  };
  if (!step) return <UnlinkedRunEvidence report={report} />;
  const selectView = (value: string) =>
    value === "story" ? onViewChange?.("story") : setPanel(value as typeof panel);
  return (
    <section
      className="flex min-h-0 min-w-0 flex-1 flex-col [@media(max-width:48rem)_and_(max-height:30rem)]:min-h-144"
      aria-label="Run workbench"
    >
      <Tabs value={panel} onValueChange={selectView} className="flex min-h-0 flex-1 flex-col gap-0">
        <RunViewTabs report={report} value={panel} onSelect={selectView} />
        {panel === "video" && report.video ? (
          <TabsContent value="video" className="min-h-0 overflow-auto">
            <RunVideoPanel
              report={report}
              video={report.video}
              selectedStepIndex={selectedStepIndex}
              onSelectStep={onSelectStep}
            />
          </TabsContent>
        ) : null}
        {panel === "network" || panel === "logs" ? (
          <TabsContent value={panel} className="flex min-h-0 flex-1 flex-col">
            {panel === "network" ? (
              <RunNetworkPanel items={network?.items ?? []} summary={network?.summary} />
            ) : (
              <RunLogPanel logs={logs} />
            )}
          </TabsContent>
        ) : null}
        <div
          className={
            panel === "video" || panel === "network" || panel === "logs"
              ? "hidden"
              : "flex min-h-0 min-w-0 flex-1"
          }
        >
          <TestWorkspace
            layout={panel === "performance" ? "balanced" : "sidebar"}
            preview={
              <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-stage">
                {showingCapture ? (
                  <RunPlaybackBar
                    kind="captures"
                    index={captures.selectedCapture}
                    count={
                      captures.reviewMode
                        ? captures.reviewItems.length
                        : captures.listedFrames.length
                    }
                    select={(index) => {
                      pause();
                      captures.setSelectedCapture(index);
                    }}
                  />
                ) : (
                  <RunPlaybackBar
                    kind="steps"
                    index={selectedStepIndex}
                    count={report.timeline.length}
                    timeline={timeline}
                    playing={playing}
                    select={(index) => {
                      pause();
                      onSelectStep(index);
                    }}
                    toggle={togglePlayback}
                  />
                )}
                <StepMedia
                  key={`${report.runId}:${showingCapture ? captures.capture?.id : step.id}`}
                  frames={
                    showingCapture ? (captures.capture ? [captures.capture] : []) : actionFrames
                  }
                  masks={
                    showingCapture && captures.showMasks && captures.selectedReview?.masks?.length
                      ? captures.selectedReview.masks
                      : undefined
                  }
                  controls={
                    !showingCapture && !actionFrames.length && captures.listedFrames.length ? (
                      <Button size="sm" variant="ghost" onClick={() => setPanel("captures")}>
                        View all captures ({captures.listedFrames.length})
                      </Button>
                    ) : undefined
                  }
                  unlinked={showingCapture}
                  actionBounds={showingCapture ? undefined : step.actionBounds}
                  beforeFramePath={showingCapture ? undefined : step.beforeFramePath}
                  fill
                  detailsForFrame={(frame) => {
                    const item = reviewItemForFrame(frame.id);
                    return item ? <CaptureDetails item={item} /> : undefined;
                  }}
                  reviewControlsForFrame={(frame) => {
                    const item = reviewItemForFrame(frame?.id);
                    if (!item || !onReviewCapture)
                      return (
                        <div className="flex min-h-10 flex-wrap items-center justify-between gap-3">
                          <div>
                            <p className="text-sm font-medium">
                              {showingCapture
                                ? frame
                                  ? "Saved screenshot"
                                  : "Capture unavailable"
                                : "Step result"}
                            </p>
                            <p className="mt-0.5 text-xs text-muted-foreground">
                              {showingCapture
                                ? frame
                                  ? "Saved with this run"
                                  : "This screenshot is unavailable."
                                : `${timelineStateLabel(step.state)}${step.durationMs === undefined ? "" : ` · ${(step.durationMs / 1000).toFixed(1)}s`}`}
                            </p>
                          </div>
                          {!showingCapture && captures.reviewMode ? (
                            <Button
                              variant="outline"
                              size="sm"
                              className="min-h-10"
                              onClick={() => setPanel("captures")}
                            >
                              Review screenshots
                            </Button>
                          ) : null}
                        </div>
                      );
                    return (
                      <div className="grid w-full gap-2">
                        {captures.reviewError ? (
                          <p
                            role="alert"
                            className="rounded-lg bg-card px-3 py-2 text-sm text-destructive"
                          >
                            {captures.reviewError}
                          </p>
                        ) : null}
                        <ReferenceCompareLine runId={report.runId} item={item} />
                        <CaptureReviewDecisions
                          reviewStatus={item.status}
                          status={
                            item.status === "accepted"
                              ? undefined
                              : item.status === "issue"
                                ? "Issue reported"
                                : item.status === "need-more-evidence"
                                  ? "More evidence requested"
                                  : "Awaiting your decision"
                          }
                          busy={captures.reviewBusy}
                          onReview={(action, reviewNote) =>
                            captures.reviewCaptures(action, [item], reviewNote)
                          }
                        />
                      </div>
                    );
                  }}
                />
              </div>
            }
            outline={
              <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-card">
                <TabsContent value={panel} className="flex min-h-0 flex-1 flex-col overflow-auto">
                  {panel === "performance" && report.performance?.length ? (
                    <RunPerformancePanel
                      series={report.performance}
                      timeline={report.timeline}
                      step={step}
                      onSeek={(at) => {
                        const matched = performanceStepAt(report.timeline, at);
                        const index = matched ? report.timeline.indexOf(matched) : -1;
                        if (index >= 0) onSelectStep(index);
                      }}
                    />
                  ) : null}
                  {panel === "steps" ? (
                    <RunStepList
                      timeline={timeline}
                      selectedStepIndex={selectedStepIndex}
                      onSelectStep={onSelectStep}
                      onToggleSetup={toggleSetup}
                      failureNotice={failureNotice}
                    />
                  ) : null}
                  <ScrollArea
                    className={panel === "steps" ? "hidden" : "min-h-0 flex-1"}
                    viewportProps={{ "aria-label": "Step report", className: "overscroll-auto" }}
                  >
                    {panel === "captures" ? (
                      captures.reviewMode && report.captureReview ? (
                        <CaptureReviewPanel
                          queue={{ ...report.captureReview, items: captures.reviewItems }}
                          showImage={false}
                          fallbackTitle={report.title}
                          frames={captures.destFrames}
                          selectedIndex={captures.selectedCapture}
                          onSelect={captures.setSelectedCapture}
                          busy={captures.reviewBusy}
                          reviewedItemKeys={captures.reviewedItemKeys}
                          onReviewMany={
                            onReviewCapture
                              ? (action, items, note) =>
                                  captures.reviewCaptures(action, items, note)
                              : undefined
                          }
                          showMasks={captures.showMasks}
                          onShowMasksChange={captures.setShowMasks}
                          fallbackConfiguration={{
                            ...(report.targetName ? { app: report.targetName } : {}),
                            ...(report.executionContext?.account
                              ? { account: report.executionContext.account }
                              : {}),
                            ...(report.executionContext?.browser
                              ? { browser: report.executionContext.browser }
                              : {}),
                            ...(report.executionContext?.viewport
                              ? { viewport: report.executionContext.viewport }
                              : {}),
                            ...(report.executionContext?.locale
                              ? { locale: report.executionContext.locale }
                              : {}),
                            ...(report.executionContext?.buildId
                              ? { build: report.executionContext.buildId }
                              : report.executionContext?.appVersion
                                ? { build: report.executionContext.appVersion }
                                : {}),
                          }}
                        />
                      ) : (
                        <RunFrameList
                          report={report}
                          listedFrames={captures.listedFrames}
                          selectedCapture={captures.selectedCapture}
                          setSelectedCapture={captures.setSelectedCapture}
                          missing={captures.reviewItems.length > 0}
                        />
                      )
                    ) : null}
                    {panel === "details" ? <StepReportDetails step={step} /> : null}
                  </ScrollArea>
                </TabsContent>
                {footer ? (
                  <div className="flex shrink-0 justify-end border-t border-border px-4 py-2">
                    {footer}
                  </div>
                ) : null}
              </div>
            }
          />
        </div>
      </Tabs>
    </section>
  );
}
