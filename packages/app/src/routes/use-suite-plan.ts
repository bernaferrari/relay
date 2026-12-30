import { usePlanScheduleActions } from "./use-plan-schedule-actions";
import { catalogQueryKeys } from "../data/catalog-queries";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate, useRouteContext } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useRunConfigurationKey } from "../data/use-persisted-run-configuration";
import { usePersistedRunConfiguration } from "../data/use-persisted-run-configuration";
import {
  compilePlanAccountColumns,
  compileSuiteTargets,
  missingPlanAccountMessage,
} from "../data/paired-configuration";
import { usePairedConfigurationWorkspace } from "../data/use-paired-configuration-workspace";
import type { ProductPlanScheduleTiming } from "../data/suite-profile-product-service";

/** After this long without a setup answer, say so next to the Run button. */
const PREVIEW_SLOW_MS = 5_000;

export function useSuitePlan(appId: string, suiteId: string, executionMode: "pilot" | "all") {
  const { suiteProfileService, catalogService, queryClient, platform, runAcrossService } =
    useRouteContext({
      from: "__root__",
    });
  const navigate = useNavigate();
  const scope = useRunConfigurationKey(platform, `suite:${suiteId}`, appId);
  const suite = useQuery({
    queryKey: ["suites", appId, suiteId],
    queryFn: () => suiteProfileService.getSuite(appId, suiteId),
    staleTime: 10_000,
  });
  const environments = useQuery({
    queryKey: ["environments", appId, suiteId],
    queryFn: () =>
      suiteProfileService.listEnvironmentProfiles({ appMapId: appId, combineId: suiteId }),
    staleTime: 10_000,
  });
  const configuration = usePersistedRunConfiguration({
    storage: platform.storage,
    key: scope.key,
    targetOptions: environments.data?.map((item) => ({ id: item.id, label: item.name })),
  });
  // Start from where this App's checks ran last time, or the only setup there is.
  const appRuns = useQuery({
    queryKey: [...catalogQueryKeys.runs, "app", appId],
    queryFn: () => catalogService.listRuns({ appMapId: appId }),
    staleTime: 5_000,
  });
  const lastProfileId = [...(appRuns.data ?? [])]
    .sort((left, right) => right.queuedAt - left.queuedAt)
    .map(
      (run) =>
        run.executionIdentity?.targetProfileId ??
        // Older runs only name the target they ran on.
        environments.data?.find((item) => item.targetId === run.executionIdentity?.deviceId)?.id,
    )
    .find((id) => id && environments.data?.some((item) => item.id === id));
  useEffect(() => {
    if (!configuration.pristine || !environments.data) return;
    const id =
      lastProfileId ?? (environments.data.length === 1 ? environments.data[0]?.id : undefined);
    if (id) configuration.setSelection({ targetProfileIds: [id], targetProfileId: id });
  }, [configuration.pristine, configuration.setSelection, environments.data, lastProfileId]);
  const paired = usePairedConfigurationWorkspace(platform);
  const compiledSuite = compileSuiteTargets(paired.workspace, environments.data ?? []);
  const accountColumns = compilePlanAccountColumns(paired.workspace, environments.data ?? []);
  const missingAccountMessage = configuration.selection.usePairedWorkspace
    ? missingPlanAccountMessage(accountColumns)
    : undefined;
  const missingAccountBlockers = missingAccountMessage
    ? [{ code: "missing-binding", message: missingAccountMessage }]
    : [];
  const selectedProfileIds = configuration.selection.usePairedWorkspace
    ? compiledSuite.profileIds
    : [
        ...(configuration.selection.targetProfileIds ??
          (configuration.selection.targetProfileId
            ? [configuration.selection.targetProfileId]
            : [])),
      ];
  const selectedEnvironment =
    selectedProfileIds.length === 1
      ? environments.data?.find((item) => item.id === selectedProfileIds[0])
      : undefined;
  const preview = useQuery({
    queryKey: [
      "suites",
      appId,
      suiteId,
      "preview",
      selectedProfileIds,
      configuration.selection.usePairedWorkspace ? paired.workspace.rows : [],
    ],
    queryFn: () =>
      suiteProfileService.previewSuite({
        appMapId: appId,
        suiteId,
        profileIds: selectedProfileIds,
        ...(configuration.selection.usePairedWorkspace
          ? {
              accounts: accountColumns.accounts,
            }
          : {}),
      }),
    enabled: Boolean(suite.data && !configuration.targetUnavailable),
    retry: false,
  });
  const start = useMutation({
    mutationFn: () => {
      if (missingAccountMessage) throw new TypeError(missingAccountMessage);
      return suiteProfileService.startSuite({
        appMapId: appId,
        suiteId,
        profileIds: selectedProfileIds,
        executionMode,
        ...(configuration.selection.usePairedWorkspace
          ? {
              accounts: accountColumns.accounts,
            }
          : {}),
      });
    },
    onSuccess: ({ batchId }) => navigate({ to: "/batches/$batchId", params: { batchId } }),
  });
  // A plan runs once at a time. A run lost to a restart keeps the slot until
  // someone stops it, so offer that right where Run was refused.
  const restart = useMutation({
    mutationFn: async (batchId: string) => {
      await runAcrossService.cancel(batchId);
      start.reset();
      await start.mutateAsync();
    },
  });
  const schedule = useMutation({
    mutationFn: (input: ProductPlanScheduleTiming) => {
      if (!suiteProfileService.schedulePlan)
        throw new TypeError("Scheduling this plan is unavailable.");
      if (missingAccountMessage) throw new TypeError(missingAccountMessage);
      const profileId = selectedProfileIds[0];
      if (!profileId) throw new TypeError("Choose a browser or device first.");
      return suiteProfileService.schedulePlan({
        appMapId: appId,
        combineId: suiteId,
        profileId,
        profileIds: selectedProfileIds,
        ...(configuration.selection.usePairedWorkspace
          ? {
              accounts: accountColumns.accounts,
            }
          : {}),
        ...input,
      });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["suites", appId, suiteId, "schedules"] });
    },
  });
  const { toggleSchedule, removeSchedule } = usePlanScheduleActions(
    suiteProfileService,
    appId,
    suiteId,
  );
  const planSchedules = useQuery({
    queryKey: ["suites", appId, suiteId, "schedules"],
    queryFn: () => {
      if (!suiteProfileService.listPlanSchedules)
        throw new TypeError("Listing schedules is unavailable.");
      return suiteProfileService.listPlanSchedules({ combineId: suiteId });
    },
    enabled: Boolean(suiteProfileService.listPlanSchedules),
    staleTime: 10_000,
  });
  const previewBlockers = [...missingAccountBlockers, ...(preview.data?.blockers ?? [])];
  const unusedInputs = (preview.data?.warnings ?? []).filter(
    (issue) => issue.code === "unused-input-data-set",
  );
  const plannedCases = preview.data?.caseCount ?? 0;
  const previewWaiting = Boolean(selectedProfileIds.length) && !preview.data && !preview.error;
  const previewChecking = previewWaiting && preview.isFetching;
  const [previewSlow, setPreviewSlow] = useState(false);
  useEffect(() => {
    if (!previewChecking) {
      setPreviewSlow(false);
      return;
    }
    const timer = window.setTimeout(() => setPreviewSlow(true), PREVIEW_SLOW_MS);
    return () => window.clearTimeout(timer);
  }, [previewChecking]);
  // The Run button is disabled until the setup check answers; say why instead of going dead.
  const runHint: { tone: "muted" | "error"; message: string } | null = !selectedProfileIds.length
    ? null
    : configuration.targetUnavailable
      ? {
          tone: "error",
          message: "This device or browser is unavailable. Choose another in run setup.",
        }
      : preview.error
        ? {
            tone: "error",
            message: `Relay could not check this Plan: ${
              preview.error instanceof Error ? preview.error.message : "unknown error"
            }`,
          }
        : previewChecking && previewSlow
          ? { tone: "muted", message: "Still checking this plan's setup…" }
          : null;
  const unfinishedBatchId = unfinishedRunOf(start.error);
  return {
    scope,
    suite,
    environments,
    configuration,
    paired,
    missingAccountBlockers,
    selectedProfileIds,
    selectedEnvironment,
    preview,
    start,
    restart,
    schedule,
    toggleSchedule,
    removeSchedule,
    planSchedules,
    previewBlockers,
    unusedInputs,
    plannedCases,
    previewChecking,
    runHint,
    unfinishedBatchId,
  };
}

/** The unfinished plan run that blocked a start, if that is why it failed. */
function unfinishedRunOf(error: unknown): string | undefined {
  const body = (error as { body?: { code?: unknown; repeatId?: unknown } } | null)?.body;
  return body?.code === "ACTIVE_REPEAT_EXISTS" && typeof body.repeatId === "string"
    ? body.repeatId
    : undefined;
}
