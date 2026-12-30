import { useTestRunControls } from "./use-test-run-controls";
import { TestPlanNavigation } from "./test-plan-navigation";
import { TestRunHistory } from "./test-run-history";

import { flattenSteps } from "./saved-test-steps";
import { TestEditor, recentAccountIds } from "./edit-test-page";
import type { PreparedBrowserRecording } from "./test-editor-browser-pane";
import { rememberRecordingInto } from "../data/record-into-test";
import { writeWorkflowPointer } from "../data/workflow-pointer";
import { recordingQueryKeys } from "../data/recording-queries";
/** @jsxImportSource react */
import { WorkbenchPage } from "../components/page-layout";
import { Button } from "@relay/ui-react/components/button";
import { useMutation } from "@tanstack/react-query";
import { Link, getRouteApi, useNavigate, useRouteContext } from "@tanstack/react-router";
import { type MouseEvent, useCallback, useEffect, useRef, useState } from "react";
import { EmptyState } from "../components/product-patterns";
import { AmbiguousTestError } from "../data/run-product-service";
import { ChooseTestApp } from "./choose-test-app";
import { TestLastRunLine, latestRunOf } from "./test-last-run";
import {
  stabilitySamplesFromRuns,
  summarizeProductStability,
} from "../data/stability-product-service";
import { PageLoading, RecordingProblem } from "./recording-shared";
import { RunRiskDialog } from "./run-risk-dialog";
import { reviewableTestStart } from "../data/start-owned-test-run";
import { useTestDocumentReview } from "../data/test-document-surface";
import { ReviewRecordingPage } from "./review-recording-page";
import { TestStartProblem } from "./test-start-problem";
import { TestRunSettings } from "./test-run-settings";
import { TestWorkspaceActions } from "./test-workspace-actions";
import { StageModeContext, TestWorkspaceStage, type StageMode } from "./test-stage";
import { productLinkClassName } from "../lib/class-names";
import { isDeviceTest } from "./test-editor-route-helpers";
import { StepOutcomesProvider } from "./test-step-outcomes";
import { RunInspection } from "./run-page";

const routeApi = getRouteApi("/tests/$testId");

export function TestPage() {
  const { platform, queryClient, productService } = useRouteContext({
    from: "__root__",
  });
  const { testId } = routeApi.useParams();
  const search = routeApi.useSearch() as {
    run?: unknown;
    step?: unknown;
    view?: unknown;
    setup?: unknown;
    target?: unknown;
    plan?: unknown;
    planApp?: unknown;
    app?: unknown;
  };
  const appScope = typeof search.app === "string" && search.app ? search.app : undefined;
  const reviewRecordingId = useTestDocumentReview(platform, search.view);
  const navigate = useNavigate({ from: "/tests/$testId" });
  const [, setSetupAnchor] = useState<HTMLElement | null>(null);
  const [devicePreviewBusy, setDevicePreviewBusy] = useState(false);
  const [preparedBrowserState, setPreparedBrowserState] = useState<
    (PreparedBrowserRecording & { testId: string }) | undefined
  >();
  const preparedBrowser =
    preparedBrowserState?.testId === testId ? preparedBrowserState : undefined;
  const setPreparedBrowser = useCallback(
    (browser: PreparedBrowserRecording | undefined) =>
      setPreparedBrowserState(browser ? { ...browser, testId } : undefined),
    [testId],
  );
  const configurationTriggerRef = useRef<HTMLButtonElement>(null);

  const [historyOpen, setHistoryOpen] = useState(false);
  // The stage shows screenshots; "live" only while staging new steps to record.
  const [stageMode, setStageMode] = useState<StageMode>("recorded");
  useEffect(() => setStageMode("recorded"), [testId]);
  const [settingsOpen, setSettingsOpen] = useState(search.setup === "run");
  const [detailsRequest, setDetailsRequest] = useState(0);
  useEffect(() => {
    setSettingsOpen(search.setup === "run");
    if (search.setup === "run") setSetupAnchor(configurationTriggerRef.current);
  }, [search.setup, testId]);
  const [evidenceStepId, setEvidenceStepId] = useState("");
  const editorScopeKey = `${appScope ?? "unscoped"}:${testId}`;
  const [editing, setEditing] = useState<{
    key: string;
    state: "loading" | "dirty" | "saving" | "saved" | "failed";
  }>({ key: editorScopeKey, state: "loading" });
  const editorState = editing.key === editorScopeKey ? editing.state : "loading";
  const onEditorStateChange = useCallback(
    (state: typeof editing.state) =>
      setEditing((current) =>
        current.key === editorScopeKey && current.state === state
          ? current
          : { key: editorScopeKey, state },
      ),
    [editorScopeKey],
  );
  const run = useTestRunControls({
    testId,
    appScope,
    search,
    settingsOpen,
    setSettingsOpen,
    editorSaved: editorState === "saved",
  });
  const deviceTest = isDeviceTest(run.selectedTarget?.kind, [
    run.profiles.data?.find((profile) => profile.id === run.test.data?.recordedProfileId)?.platform,
    ...(run.editorDocument.data?.recordedPlatforms ?? []),
  ]);
  // Record more steps into this Test, after the selected step, as its login.
  const record = useMutation({
    mutationFn: async () => {
      if (!run.test.data || (!preparedBrowser && !run.targetReady))
        throw new TypeError("Choose a ready device or browser first.");
      if (preparedBrowser && !preparedBrowser.sessionId)
        throw new TypeError("Wait for the live browser to connect before recording.");
      if (preparedBrowser?.busy)
        throw new TypeError("Wait for the current browser action to finish before recording.");
      if (devicePreviewBusy)
        throw new TypeError("Wait for the current device action to finish before recording.");
      const afterStepId = run.test.data.steps?.some((step) => step.id === evidenceStepId)
        ? evidenceStepId
        : undefined;
      const state = await productService.begin({
        title: `${run.test.data.name} · added steps`,
        appMapId: run.test.data.appMapId,
        targetId: preparedBrowser?.targetId ?? run.targetId,
        ...(preparedBrowser?.sessionId ? { liveSessionId: preparedBrowser.sessionId } : {}),
        ...(preparedBrowser
          ? preparedBrowser.authenticationFixtureId
            ? { authenticationFixtureId: preparedBrowser.authenticationFixtureId }
            : {}
          : run.selectedProfile?.account
            ? { authenticationFixtureId: run.selectedProfile.account.id }
            : {}),
      });
      const workflowId = state.snapshot?.workflow?.workflowId;
      if (!workflowId)
        throw new TypeError(state.recovery?.detail ?? "Relay could not start recording.");
      await rememberRecordingInto(platform, workflowId, {
        testId,
        testName: run.test.data.name,
        appMapId: run.test.data.appMapId,
        ...(afterStepId ? { afterStepId } : {}),
      });
      await writeWorkflowPointer(platform, workflowId);
      queryClient.setQueryData<string | null>(recordingQueryKeys.pointer, workflowId);
      queryClient.setQueryData<string | null>(recordingQueryKeys.reconciledPointer, workflowId);
      return workflowId;
    },
    onSuccess: (workflowId) =>
      void navigate({ to: "/recordings/$recordingId", params: { recordingId: workflowId } }),
  });
  const attachedRunId =
    run.pinnedRunId ??
    [...(run.recentRuns.data ?? [])].sort((a, b) => b.queuedAt - a.queuedAt)[0]?.id;
  const loading = run.test.isPending;
  const evidenceSteps = flattenSteps(run.test.data?.steps ?? []);
  const selectedEvidenceStep =
    evidenceSteps.find((step) => step.id === evidenceStepId) ?? evidenceSteps.at(0);
  const stabilityRuns = run.completeStabilityRuns.data ?? run.recentRuns.data;
  const stabilityHistoryComplete = run.completeStabilityRuns.data !== undefined;
  const stability = stabilityRuns
    ? summarizeProductStability({
        samples: stabilitySamplesFromRuns(stabilityRuns),
        historyComplete: stabilityHistoryComplete,
        scope: { testId },
      })
    : undefined;

  const pendingReview = reviewableTestStart(run.start.data);
  const riskReview =
    pendingReview &&
    pendingReview.request.testId === testId &&
    pendingReview.request.appMapId === run.test.data?.appMapId &&
    pendingReview.request.targetId === run.targetId &&
    !run.usePairs &&
    !run.activeRun &&
    pendingReview.request.documentRevision === run.editorDocument.data?.revision
      ? pendingReview.review
      : undefined;
  const runSettings = (
    <TestRunSettings
      testId={testId}
      textInputs={run.textInputs}
      activeRun={Boolean(run.activeRun)}
      targets={run.targets}
      recordedPlatforms={run.recordedPlatforms}
      profiles={run.profiles}
      builds={run.builds}
      configuration={run.configuration}
      pairedCount={run.paired.workspace.rows.length}
      targetId={run.targetId}
      lastRunTargetId={run.lastRunTargetId}
      canStart={run.canStart}
      editorState={editorState}
      profileBlocker={run.profileBlocker}
      scopeError={run.scope.error}
      onRetryScope={run.scope.retry}
      startPending={run.start.isPending}
      onStart={() => run.start.mutate()}
    />
  );

  if (reviewRecordingId) return <ReviewRecordingPage recordingId={reviewRecordingId} />;

  function focusRunSetup(event: MouseEvent<HTMLButtonElement>) {
    setSetupAnchor(event.currentTarget);
    setSettingsOpen(true);
  }

  function runOrFocusSetup(event: MouseEvent<HTMLButtonElement>) {
    if (!run.canStart) {
      focusRunSetup(event);
      return;
    }
    run.start.mutate();
  }

  return (
    <WorkbenchPage className="flex h-full min-h-0 flex-col overflow-auto !p-0">
      {typeof search.plan === "string" && typeof search.planApp === "string" ? (
        <TestPlanNavigation testId={testId} planId={search.plan} appId={search.planApp} />
      ) : null}
      <TestWorkspaceActions
        testId={testId}
        meta={
          run.test.data &&
          (run.recentRuns.isLoading ||
            run.recentRuns.isError ||
            run.recentRuns.data?.length ||
            run.liveRunId) ? (
            <TestLastRunLine
              history={run.recentRuns}
              running={Boolean(run.start.isPending || run.activeRun || run.liveRunId)}
            />
          ) : undefined
        }
        appMapId={run.test.data?.appMapId}
        testName={run.editorDocument.data?.test.name ?? run.test.data?.name}
        browserRecording={Boolean(
          run.editorDocument.data?.recordedPlatforms?.includes("browser") &&
          run.editorDocument.data.test.steps.some(
            (step) => step.kind === "instruction" && step.binding.status === "resolved",
          ),
        )}
        testPresent={Boolean(run.test.data)}
        inPlan={typeof search.plan === "string"}
        activeRun={Boolean(run.activeRun || run.liveRunId)}
        attachedRunId={attachedRunId}
        liveRunId={run.liveRunId}
        onOpenDetails={() => setDetailsRequest((count) => count + 1)}
        startPending={run.start.isPending}
        refreshingDocument={run.editorDocument.isFetching}
        configurationLabel={run.configurationLabel}
        configurationName={
          run.usePairs
            ? `${run.paired.workspace.rows.length} configuration${run.paired.workspace.rows.length === 1 ? "" : "s"}`
            : [
                run.selectedProfile?.account?.name ??
                  (run.configuration.selection.savedProfileId
                    ? run.selectedProfile?.name
                    : undefined),
                run.selectedTarget?.name,
                run.configuration.selection.buildId
                  ? (run.selectedBuild?.name ?? "Build unavailable")
                  : undefined,
                run.configuration.selection.startupMode === "cold" ? "Restart app" : undefined,
              ]
                .filter(Boolean)
                .join(" · ") || "Run settings"
        }
        profileBlocked={Boolean(run.profileBlocker)}
        onRun={runOrFocusSetup}
        settingsOpen={settingsOpen}
        onSettingsOpen={setSettingsOpen}
        configurationTriggerRef={configurationTriggerRef}
        runSettings={runSettings}
        hasRecentRuns={Boolean(run.recentRuns.data?.length)}
        onHistoryOpen={() => setHistoryOpen(true)}
      />

      {riskReview ? (
        <RunRiskDialog
          review={riskReview}
          testName={run.editorDocument.data?.test.name ?? run.test.data?.name ?? "Test"}
          setup={run.configurationLabel}
          disabled={!run.canStart || run.start.isPending}
          onCancel={() => run.start.reset()}
          onConfirm={() => run.start.mutate(run.start.data)}
        />
      ) : null}
      {loading ? <PageLoading label="Loading the test and available devices…" /> : null}
      {run.test.error instanceof AmbiguousTestError ? (
        <ChooseTestApp testId={testId} owners={run.test.error.owners} />
      ) : null}
      <RecordingProblem
        className="mx-4 my-3 !mt-3 !max-w-none"
        operation="run"
        error={
          (run.test.error instanceof AmbiguousTestError ? null : run.test.error) ??
          run.targets.error
        }
        onRetry={() => {
          if (run.test.isError) void run.test.refetch();
          if (run.targets.isError) void run.targets.refetch();
        }}
        retrying={run.test.isFetching || run.targets.isFetching}
      />
      <RecordingProblem
        className="mx-4 my-3 !mt-3 !max-w-none"
        error={record.error}
        action={
          <Button size="sm" variant="outline" onClick={() => record.reset()}>
            Dismiss
          </Button>
        }
      />
      <TestStartProblem
        testId={testId}
        appMapId={run.test.data?.appMapId}
        deviceTest={deviceTest}
        site={
          run.editorDocument.data?.test.startUrl ?? run.editorDocument.data?.test.originApplication
        }
        error={run.start.error}
        recovery={riskReview ? undefined : run.start.data?.recovery}
        closeSetup={() => {
          run.start.reset();
          setSettingsOpen(false);
        }}
        reviewSetup={(event) => {
          run.start.reset();
          focusRunSetup(event);
        }}
      />

      {!loading && !run.test.data && !run.test.isError ? (
        <EmptyState
          title="This test is not available"
          detail="It may have been removed or may belong to another app. Choose a saved test to continue."
          action={
            <Link className={productLinkClassName} to="/tests">
              Browse saved tests
            </Link>
          }
        />
      ) : null}

      {!run.test.isPending && run.test.data ? (
        // One page in two states: while a run is live it plays here; afterwards the
        // steps return, each showing how it last ran. No Test/Result tabs to flip.
        run.liveRunId ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden border-t border-border">
            <RunInspection key={run.liveRunId} runId={run.liveRunId} testId={testId} embedded />
          </div>
        ) : (
          <StepOutcomesProvider runId={run.latestRun?.id} report={run.latestReport.data}>
            <StageModeContext.Provider
              value={{
                mode: stageMode,
                setMode: setStageMode,
                recording: {
                  start: () => record.mutate(),
                  pending: record.isPending,
                  // Web steps continue in the staged browser session; devices in place.
                  ready: deviceTest
                    ? run.targetReady && !devicePreviewBusy
                    : Boolean(preparedBrowser?.sessionId) && !preparedBrowser?.busy,
                },
              }}
            >
              <div className="flex min-h-0 flex-1 flex-col border-t border-border">
                <TestEditor
                  testId={testId}
                  appMapId={run.test.data.appMapId}
                  onEditingStateChange={onEditorStateChange}
                  stepId={typeof search.step === "string" ? search.step : undefined}
                  onStepChange={(step) =>
                    void navigate({ search: (previous) => ({ ...previous, step }), replace: true })
                  }
                  onSelectedStepChange={(step) => setEvidenceStepId(step ?? "")}
                  detailsRequest={detailsRequest}
                  recordSteps={{
                    // Opens the live app to stage the new steps; Start recording begins them.
                    onRecord: () => setStageMode("live"),
                    pending: record.isPending,
                    disabled: record.isPending || stageMode === "live",
                  }}
                  stage={
                    <TestWorkspaceStage
                      key={testId}
                      step={selectedEvidenceStep}
                      lastRun={latestRunOf(run.recentRuns.data)}
                      deviceTest={deviceTest}
                      target={run.selectedTarget}
                      onDeviceBusyChange={setDevicePreviewBusy}
                      browser={
                        run.editorDocument.data
                          ? {
                              appMapId: run.editorDocument.data.appMapId,
                              startUrl:
                                run.editorDocument.data.test.startUrl ??
                                run.editorDocument.data.test.originApplication,
                              browserTargetIds: run.editorDocument.data.browserTargetIds,
                              recentAccountIds: recentAccountIds(run.recentRuns.data),
                              onPreparedBrowserChange: setPreparedBrowser,
                            }
                          : undefined
                      }
                    />
                  }
                />
              </div>
            </StageModeContext.Provider>
          </StepOutcomesProvider>
        )
      ) : null}

      <TestRunHistory
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        testId={testId}
        name={run.test.data?.name}
        runs={run.recentRuns.data ?? []}
        stability={stability}
        historyComplete={stabilityHistoryComplete}
      />
    </WorkbenchPage>
  );
}
