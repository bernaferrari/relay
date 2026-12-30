import { useNewTestPreviewSession } from "./use-new-test-preview-session";
import type { createRecordingSetupAdmission } from "../data/recording-setup-admission";
import { useNativeAppStartContext } from "./use-native-app-start-context";
import { useNewTestPreviewInput } from "./use-new-test-preview-input";
import type { useNewTestSetup, useNewTestTargets } from "./use-new-test-setup";
import { useNewTestDeviceRecovery } from "./use-new-test-device-recovery";
import { friendlyPreviewIssue } from "./new-test-setup-helpers";
import { useRouteContext } from "@tanstack/react-router";
import { useRef, useState } from "react";
import type {
  LiveTargetBrowserContext,
  LiveTargetSession,
  LiveTargetStatus,
} from "../data/live-target-session";

export function useRecordingSetupPreview({
  targets,
  targetId,
  startup,
  setupMode,
  reviewing,
  requestedOriginApplication,
}: {
  targets: ReturnType<typeof useNewTestTargets>;
  targetId: string;
  startup: ReturnType<typeof createRecordingSetupAdmission>;
  setupMode: ReturnType<typeof useNewTestSetup>["setupMode"];
  reviewing: boolean;
  requestedOriginApplication?: string;
}) {
  const { platform, productService, deviceService } = useRouteContext({ from: "__root__" });
  const previewCanvas = useRef<HTMLCanvasElement>(null);
  const previewSession = useRef<LiveTargetSession | undefined>(undefined);
  const [previewStatus, setPreviewStatus] = useState<LiveTargetStatus>("idle");
  const [browserContext, setBrowserContext] = useState<LiveTargetBrowserContext>();
  const [previewIssue, setPreviewIssue] = useState<string>();
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const selectedTarget = targets.data?.targetOptions.find((target) => target.targetId === targetId);
  const { originApplication, setOriginApplication, openedApplication, markOpened } =
    useNativeAppStartContext({
      service: deviceService,
      target: selectedTarget,
      targetId,
      requestedOriginApplication,
    });
  const reconnectPreview = useNewTestDeviceRecovery({
    deviceService,
    targetId,
    admission: startup,
    refetchTargets: () => targets.refetch(),
    onRecovered: () => setPreviewAttempt((value) => value + 1),
    onError: () =>
      setPreviewIssue("Could not connect to this device. Keep it running, then try again."),
  });
  useNewTestPreviewSession({
    target: selectedTarget,
    canvas: previewCanvas,
    sessionRef: previewSession,
    service: productService,
    attempt: previewAttempt,
    mode: setupMode,
    enabled: !reviewing && setupMode !== "desktop",
    onSnapshot: (state) => {
      setPreviewStatus(state.status);
      setPreviewIssue(
        state.issue
          ? friendlyPreviewIssue(state.issue)
          : state.status === "offline" || state.status === "closed" || state.status === "degraded"
            ? "The live preview stopped. Reopen it to continue."
            : undefined,
      );
      setBrowserContext(state.browserContext);
    },
  });
  function openedApp(application: string) {
    markOpened(application);
    if (!application) return;
    // Launch succeeded; retain input uncertainty while reopening observation only.
    setPreviewStatus("connecting");
    setPreviewIssue(undefined);
    setPreviewAttempt((value) => value + 1);
  }

  const previewInput = useNewTestPreviewInput({
    target: selectedTarget,
    session: previewSession,
    storage: platform.storage,
    service: productService,
    attempt: previewAttempt,
  });

  return {
    selectedTarget,
    originApplication,
    setOriginApplication,
    openedApplication,
    reconnectPreview,
    openedApp,
    previewInput,
    previewStatus,
    browserContext,
    previewIssue,
    previewCanvas,
    retryPreview: () => setPreviewAttempt((value) => value + 1),
  };
}
