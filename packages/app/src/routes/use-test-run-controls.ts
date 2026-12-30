import { useTestRunSetup } from "../data/use-test-run-setup";
import { runSetupProfile } from "../data/run-setup-profile";
import { catalogQueryKeys } from "../data/catalog-queries";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate, useRouteContext } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { runQueryKeys } from "../data/run-queries";
import { AmbiguousTestError } from "../data/run-product-service";
import { readRunPointer, writeRunPointer } from "../data/run-pointer";
import { useLatestTestReport } from "../hooks/use-latest-test-report";
import {
  WORKSPACE_DESTINATION_KEY,
  parseWorkspaceDestination,
  startConfigurationAdmission,
  workspaceDestinationDecision,
  workspaceDestinationQueryKey,
} from "../layout/destination-summary";
import { usePairedConfigurationWorkspace } from "../data/use-paired-configuration-workspace";
import {
  type OwnedTestRunResult,
  startOwnedTestRun,
  testStartRequests,
} from "../data/start-owned-test-run";
import { staleTestMessage } from "./test-start-problem";
import { testRunDestinationCopy } from "../data/test-run-targets";
import { useTestTextInputs } from "../data/use-test-text-inputs";

export function useTestRunControls({
  testId,
  appScope,
  search,
  settingsOpen,
  setSettingsOpen,
  editorSaved,
}: {
  testId: string;
  appScope?: string;
  search: { run?: unknown; target?: unknown };
  settingsOpen: boolean;
  setSettingsOpen(value: boolean): void;
  editorSaved: boolean;
}) {
  const { runService, platform, queryClient, testEditorService } = useRouteContext({
    from: "__root__",
  });
  const navigate = useNavigate({ from: "/tests/$testId" });
  const searchRunId = typeof search.run === "string" ? search.run : undefined;
  const [pinnedRunId, setPinnedRunId] = useState<string | undefined>(searchRunId);
  const [startingRun, setStartingRun] = useState<{ testId: string; runId: string }>();
  const startedForTestId = useRef<string | undefined>(undefined);
  const testIdRef = useRef(testId);
  testIdRef.current = testId;
  const test = useQuery({
    queryKey: runQueryKeys.test(testId, appScope),
    queryFn: () => runService.getTest(testId, appScope),
    retry: (count, error) => !(error instanceof AmbiguousTestError) && count < 2,
  });
  const { recentRuns, latestRun, latestReport } = useLatestTestReport(runService, testId, appScope);
  const completeStabilityRuns = useQuery({
    queryKey: runQueryKeys.testStability(testId),
    queryFn: () => runService.listTestRunsComplete!(testId),
    enabled: typeof runService.listTestRunsComplete === "function",
  });
  const pointer = useQuery({
    queryKey: runQueryKeys.pointer,
    queryFn: async () => (await readRunPointer(platform)) ?? null,
    staleTime: Infinity,
  });
  const builds = useQuery({
    queryKey: ["run-config", "builds"],
    queryFn: () => runService.listBuilds?.() ?? Promise.resolve([]),
    enabled: typeof runService.listBuilds === "function",
    staleTime: 15_000,
  });
  const recordingTargetId = typeof search.target === "string" ? search.target : undefined;
  // A Test usually runs where it ran last time; start there instead of asking.
  const lastRunTargetId = [...(recentRuns.data ?? [])]
    .sort((left, right) => right.queuedAt - left.queuedAt)
    .find((run) => run.executionIdentity?.deviceId)?.executionIdentity?.deviceId;
  const { targets, profiles, editorDocument, recordedPlatforms, scope, configuration } =
    useTestRunSetup({
      platform,
      testId,
      appMapId: test.data?.appMapId,
      recordedProfileId: test.data?.recordedProfileId,
      requestedTargetId: recordingTargetId,
      lastRunTargetId,
      lastRunTargetPending: recentRuns.isEnabled && recentRuns.isPending,
      discoverAlternatives: settingsOpen,
      runService,
      testEditorService,
    });
  const targetId = configuration.selection.targetId ?? "";
  const textInputs = useTestTextInputs(editorDocument.data, testEditorService);
  const targetReady = Boolean(targets.data?.some((target) => target.targetId === targetId));
  const selectedProfile = runSetupProfile(
    profiles.data,
    targetId,
    configuration.selection.savedProfileId,
  );
  const admission = startConfigurationAdmission({
    savedProfileId:
      configuration.selection.savedProfileId ??
      (selectedProfile?.account ? selectedProfile.id : undefined),
    targetId,
    profiles: profiles.isEnabled ? profiles.data : undefined,
    profilesStatus: profiles.isEnabled && profiles.isPending ? "pending" : "success",
    selectedBuildId: configuration.selection.buildId,
    builds: builds.isEnabled ? builds.data : undefined,
    buildsStatus: builds.isEnabled && builds.isPending ? "pending" : "success",
  });
  const profileBlocker = admission.blockers.find((item) => item.id === "saved-profile");
  const paired = usePairedConfigurationWorkspace(platform);
  const usePairs = configuration.selection.usePairedWorkspace === true;
  const pairedPlatformReady = !recordedPlatforms || recordedPlatforms.includes("browser");
  const selectedTarget = targets.data?.find((target) => target.targetId === targetId);
  const selectedBuild = builds.data?.find((build) => build.id === configuration.selection.buildId);
  const configurationLabel = usePairs
    ? `${paired.workspace.rows.length} paired configurations`
    : selectedTarget
      ? [
          selectedTarget.name,
          selectedProfile?.account?.name ??
            (configuration.selection.savedProfileId ? selectedProfile?.name : undefined),
          configuration.selection.buildId
            ? (selectedBuild?.name ?? "Selected build unavailable")
            : "Current build",
          configuration.selection.startupMode === "cold" ? "Restart app" : undefined,
        ]
          .filter(Boolean)
          .join(" · ")
      : testRunDestinationCopy(recordedPlatforms).placeholder;
  const canStart =
    (usePairs ? pairedPlatformReady && paired.workspace.rows.length > 0 : targetReady) &&
    !configuration.loading &&
    !editorDocument.isFetching &&
    admission.status === "ready" &&
    textInputs.ready &&
    !(usePairs && Object.keys(textInputs.variables).length) &&
    editorSaved;
  const start = useMutation({
    retry: false,
    mutationFn: async (confirmedReview: OwnedTestRunResult | void) => {
      if (!test.data || !canStart) {
        throw new TypeError(
          admission.blockers[0]?.detail ?? "Choose a ready device or browser for this run.",
        );
      }
      const acknowledged = queryClient.getQueryData<{ revision: number }>([
        "test-editor",
        testId,
        test.data.appMapId,
      ]);
      const current = await testEditorService.get(testId, test.data.appMapId);
      if (!acknowledged || !current || current.revision !== acknowledged.revision) {
        throw new TypeError(staleTestMessage);
      }
      return startOwnedTestRun({
        ...(confirmedReview ? { confirmedReview } : {}),
        requests: testStartRequests({
          usePairedWorkspace: usePairs,
          workspace: paired.workspace,
          testId,
          appMapId: test.data.appMapId,
          documentRevision: acknowledged.revision,
          targetId,
          targetKind: selectedTarget?.kind,
          targetProfileId: admission.start.targetProfileId,
          profiles: profiles.data,
          variables: textInputs.variables,
          sourceRevision: admission.start.sourceRevision,
          startup:
            configuration.selection.startupMode === "cold" ? { mode: "cold" as const } : undefined,
        }),
        start: (request) => runService.start(request),
        inspect: (workflowId) => runService.inspect(workflowId),
        remember: async (durable, workflowId, runId) => {
          setStartingRun({ testId, runId });
          setSettingsOpen(false);
          void queryClient.invalidateQueries({ queryKey: catalogQueryKeys.runs });
          void queryClient.invalidateQueries({ queryKey: catalogQueryKeys.tests });
          await writeRunPointer(platform, { workflowId, runId, testId });
          queryClient.setQueryData(runQueryKeys.pointer, {
            workflowId,
            runId,
            testId,
          });
          queryClient.setQueryData(runQueryKeys.workflow(workflowId), durable);
          startedForTestId.current = testId;
        },
        ...(runService.startBatch
          ? { startBatch: (requests) => runService.startBatch!(requests) }
          : {}),
      });
    },
    onSuccess: (state) => {
      setStartingRun(undefined);
      if (state.riskReview) setSettingsOpen(false);
      if (state.batchId) {
        startedForTestId.current = testId;
        void navigate({
          to: "/batches/$batchId",
          params: { batchId: state.batchId },
        });
        return;
      }
      const runId = state.run?.runId;
      if (runId && startedForTestId.current === testIdRef.current) {
        setSettingsOpen(false);

        setPinnedRunId(runId);
        void navigate({
          search: (previous) => ({ ...previous, setup: undefined, run: runId }),
          replace: true,
        });
      }
    },
  });
  const workspaceDestination = useQuery({
    queryKey: workspaceDestinationQueryKey,
    queryFn: async () =>
      parseWorkspaceDestination((await platform.storage.get(WORKSPACE_DESTINATION_KEY)) ?? null) ??
      null,
    staleTime: Infinity,
  });
  const appliedDestination = useRef<string | undefined>(undefined);
  const selectionRef = useRef(configuration.selection);
  selectionRef.current = configuration.selection;
  useEffect(() => {
    if (configuration.loading || !targets.data?.length) return;
    if (recordingTargetId && !configuration.restored && !configuration.edited) return;
    const decision = workspaceDestinationDecision({
      storedTargetId: workspaceDestination.data?.targetId,
      lastAppliedTargetId: appliedDestination.current,
      currentTargetId: selectionRef.current.targetId,
      availableTargetIds: targets.data.map((target) => target.targetId),
      origin: configuration.edited
        ? "explicit-user-selection"
        : configuration.restored
          ? "saved-test"
          : "workspace-default",
      protectedTargetId: selectionRef.current.targetId,
    });
    if (decision.kind === "skip") return;
    appliedDestination.current = workspaceDestination.data?.targetId;
    if (decision.kind === "remember") return;
    configuration.setSelection({
      ...selectionRef.current,
      targetId: decision.targetId,
    });
  }, [
    configuration.loading,
    configuration.edited,
    configuration.restored,
    configuration.setSelection,
    targets.data,
    workspaceDestination.data?.targetId,
    recordingTargetId,
  ]);

  useEffect(() => {
    setPinnedRunId(searchRunId);
  }, [testId, searchRunId]);
  useEffect(() => {
    if (searchRunId || pointer.data?.testId !== testId || !pointer.data?.runId) return;
    const { runId } = pointer.data;
    setPinnedRunId(runId);
    void navigate({
      search: (previous) => ({ ...previous, run: runId }),
      replace: true,
    });
  }, [navigate, pointer.data?.runId, pointer.data?.testId, searchRunId, testId]);

  // The run pointer is workspace-wide. It should only interrupt the document
  // that owns the run; a run for another Test belongs in Activity, not here.
  const activeRun = pointer.data?.testId === testId ? pointer.data : undefined;
  const liveRunId =
    activeRun?.runId ?? (startingRun?.testId === testId ? startingRun.runId : undefined);
  // When a live run ends, refresh history so the header and step outcomes update at once.
  const finishedRunId = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (liveRunId) {
      finishedRunId.current = liveRunId;
      return;
    }
    if (!finishedRunId.current) return;
    finishedRunId.current = undefined;
    void queryClient.invalidateQueries({ queryKey: catalogQueryKeys.tests });
    void queryClient.invalidateQueries({ queryKey: ["catalog", "runs", "test", testId] });
    void queryClient.invalidateQueries({ queryKey: ["catalog", "run-report"] });
  }, [liveRunId, queryClient, testId]);
  return {
    pinnedRunId,
    test,
    recentRuns,
    latestRun,
    latestReport,
    completeStabilityRuns,
    builds,
    lastRunTargetId,
    targets,
    profiles,
    editorDocument,
    recordedPlatforms,
    scope,
    configuration,
    targetId,
    textInputs,
    targetReady,
    selectedProfile,
    profileBlocker,
    paired,
    usePairs,
    selectedTarget,
    selectedBuild,
    configurationLabel,
    canStart,
    start,
    activeRun,
    liveRunId,
  };
}
