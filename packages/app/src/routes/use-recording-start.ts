import type { createRecordingSetupAdmission } from "../data/recording-setup-admission";
import { useDescribeWebsiteTest, useWebsiteApp } from "./use-website-test-start";
import { NEW_TEST_DRAFT_KEY } from "./new-test-setup-helpers";
import { startManagedBrowser } from "./new-test-browser-setup";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate, useRouteContext } from "@tanstack/react-router";
import { useState } from "react";
import { recordingQueryKeys } from "../data/recording-queries";
import {
  clearWorkflowPointerIfCurrent,
  readWorkflowPointer,
  writeWorkflowPointer,
} from "../data/workflow-pointer";
import { websiteHost, type WebsiteAccount } from "./new-test-quick-start";

export function useCurrentRecording() {
  const { queryClient, productService, platform } = useRouteContext({ from: "__root__" });
  const activePointer = useQuery({
    queryKey: recordingQueryKeys.reconciledPointer,
    queryFn: async () => {
      const workflowId = await readWorkflowPointer(platform);
      if (!workflowId) return null;
      const current = await productService.inspect(workflowId);
      const stage = current.snapshot?.stage;
      if (!current.recovery && (stage === "cancelled" || stage === "committed")) {
        await clearWorkflowPointerIfCurrent(platform, workflowId);
        queryClient.setQueryData<string | null>(recordingQueryKeys.pointer, null);
        return null;
      }
      return workflowId;
    },
    staleTime: Infinity,
  });
  const activeRecording = useQuery({
    queryKey: recordingQueryKeys.workflow(activePointer.data ?? ""),
    queryFn: () => productService.inspect(activePointer.data!),
    enabled: Boolean(activePointer.data),
  });
  const blocksNewRecording = Boolean(
    activePointer.data && activeRecording.data?.snapshot?.stage !== "reviewing",
  );
  return { activePointer, blocksNewRecording };
}

type WebsiteSetup =
  | { phase: "idle" }
  | { phase: "starting"; message: string }
  | { phase: "failed"; error: string };

export function useRecordingStart({
  startup,
  apps,
  requestedAppId,
  appId,
  targetId,
  targetKind,
  originApplication,
  path,
  websiteReady,
  onWebsiteReady,
}: {
  startup: ReturnType<typeof createRecordingSetupAdmission>;
  apps: Parameters<typeof useWebsiteApp>[0];
  requestedAppId?: string;
  appId: string;
  targetId: string;
  targetKind?: "browser" | "device";
  originApplication: string;
  path?: { id: string; fromScreenId: string; fromTitle: string; toTitle?: string } | null;
  websiteReady: boolean;
  onWebsiteReady(app: string, target: string): void;
}) {
  const { queryClient, productService, platform, browserSpacesService } = useRouteContext({
    from: "__root__",
  });
  const navigate = useNavigate();
  const [website, setWebsite] = useState<WebsiteSetup>({ phase: "idle" });
  const clearError = () =>
    setWebsite((current) => (current.phase === "failed" ? { phase: "idle" } : current));
  const setQuickProgress = (message?: string) =>
    setWebsite((current) =>
      message
        ? { phase: "starting", message }
        : current.phase === "failed"
          ? current
          : { phase: "idle" },
    );
  const setQuickError = (error?: string) =>
    setWebsite(error ? { phase: "failed", error } : { phase: "idle" });
  const appForWebsite = useWebsiteApp(apps, requestedAppId);
  const describeWebsiteTest = useDescribeWebsiteTest({
    appForWebsite,
    setProgress: setQuickProgress,
    setError: setQuickError,
  });
  const begin = useMutation({
    mutationFn: async (chosen?: {
      appId: string;
      targetId: string;
      targetKind?: "device" | "browser";
      title: string;
      authenticationFixtureId?: string;
    }) => {
      const recordingTargetKind = chosen?.targetKind ?? targetKind;
      const suggestedName =
        chosen?.title ??
        (path
          ? `${path.fromTitle} to ${path.toTitle ?? "Finish"}`
          : `${apps?.find((app) => app.id === appId)?.name ?? "New Test"} recording`);
      const state = await productService.begin({
        title: suggestedName,
        appMapId: chosen?.appId ?? appId,
        targetId: chosen?.targetId ?? targetId,
        ...(recordingTargetKind ? { targetKind: recordingTargetKind } : {}),
        ...(chosen?.authenticationFixtureId
          ? { authenticationFixtureId: chosen.authenticationFixtureId }
          : {}),
        ...(originApplication.trim() ? { originApplication: originApplication.trim() } : {}),
        ...(path
          ? {
              sourceScreenId: path.fromScreenId,
              pendingConnectionId: path.id,
            }
          : {}),
      });
      const workflowId = state.snapshot?.workflow?.workflowId;
      if (workflowId) {
        await writeWorkflowPointer(platform, workflowId);
        queryClient.setQueryData<string | null>(recordingQueryKeys.pointer, workflowId);
        queryClient.setQueryData<string | null>(recordingQueryKeys.reconciledPointer, workflowId);
      } else if (!state.recovery) {
        throw new TypeError("Relay could not start this recording.");
      }
      return state;
    },
    onSuccess: async (state) => {
      if (state.recovery) return;
      const workflowId = state.snapshot?.workflow?.workflowId;
      if (!workflowId) return;
      await Promise.resolve(platform.storage.remove?.(NEW_TEST_DRAFT_KEY));
      await navigate({ to: "/recordings/$recordingId", params: { recordingId: workflowId } });
    },
  });

  async function startWebsiteTest(url: string, account?: WebsiteAccount) {
    const host = websiteHost(url);
    setQuickError(undefined);
    try {
      if (!websiteReady) {
        throw new Error(
          "Saved accounts or browsers are unavailable. Check the connection and retry.",
        );
      }
      setQuickProgress(account ? `Opening ${host} as ${account.name}…` : `Opening ${host}…`);
      // Guest starts with an empty browser: even an unsaved login can leave cookies
      // and a different current page in a previously used browser.
      const browserTargetId = await startManagedBrowser(
        browserSpacesService,
        account?.targetId,
        url,
      );
      setQuickProgress("Preparing recording…");
      await Promise.resolve(
        platform.storage.set(`relay:website-account:${host}`, account?.reference ?? ""),
      );
      const chosenApp = await appForWebsite(host, browserTargetId);
      await queryClient.invalidateQueries({ queryKey: ["browser-spaces"] });
      await queryClient.invalidateQueries({ queryKey: recordingQueryKeys.apps });
      onWebsiteReady(chosenApp, browserTargetId);
      await begin.mutateAsync({
        appId: chosenApp,
        targetId: browserTargetId,
        targetKind: "browser",
        title: `Test on ${host}`,
        ...(account ? { authenticationFixtureId: account.reference } : {}),
      });
    } catch (error) {
      setQuickError(
        error instanceof Error && error.message
          ? `Relay could not start ${host}: ${error.message}`
          : `Relay could not start ${host}. Try again.`,
      );
    } finally {
      setQuickProgress(undefined);
    }
  }

  return {
    begin,
    clearError,
    quickProgress: website.phase === "starting" ? website.message : undefined,
    quickError: website.phase === "failed" ? website.error : undefined,
    // Acquire the admission before provisioning, including clicks received
    // before React presents the busy state.
    startWebsiteTest: (url: string, account?: WebsiteAccount) =>
      startup.run(() => startWebsiteTest(url, account)),
    describeWebsiteTest: (goal: string, url: string, account?: WebsiteAccount) =>
      startup.run(() => describeWebsiteTest(goal, url, account)),
  };
}
