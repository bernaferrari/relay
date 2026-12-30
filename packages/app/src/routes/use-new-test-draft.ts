import type { useNewTestTargets } from "./use-new-test-setup";
import { NEW_TEST_DRAFT_KEY, readNewTestDraft } from "./new-test-setup-helpers";
import { useQuery } from "@tanstack/react-query";
import { useRouteContext } from "@tanstack/react-router";
import { useEffect, useState } from "react";

export function useNewTestDraft({
  appId,
  targetId,
  requestedAppId,
  requestedTargetId,
  targets,
  deviceOnly,
  newBrowserOpen,
  setAppId,
  setTargetId,
}: {
  appId: string;
  targetId: string;
  requestedAppId?: string;
  requestedTargetId?: string;
  targets: ReturnType<typeof useNewTestTargets>;
  deviceOnly: boolean;
  newBrowserOpen: boolean;
  setAppId(id: string): void;
  setTargetId(id: string): void;
}) {
  const { platform } = useRouteContext({ from: "__root__" });
  const [draftRestored, setDraftRestored] = useState(false);
  const draft = useQuery({
    queryKey: ["recording", "new-test-draft"],
    queryFn: () => readNewTestDraft(platform),
    staleTime: Infinity,
  });
  useEffect(() => {
    if (draftRestored || !draft.isFetched || !targets.isSuccess) return;
    if (!requestedAppId && !appId && draft.data?.appId) setAppId(draft.data.appId);
    // A remembered device is a convenience, not an explicit request to wait
    // for hardware that may no longer be connected.
    if (!requestedTargetId && !targetId) {
      const saved = targets.data.targetOptions.find(
        (target) =>
          target.targetId === draft.data?.targetId && (!deviceOnly || target.kind === "device"),
      );
      if (saved) setTargetId(saved.targetId);
    }
    setDraftRestored(true);
  }, [
    appId,
    draft.data,
    draft.isFetched,
    draftRestored,
    requestedAppId,
    requestedTargetId,
    targetId,
    targets.data,
    targets.isSuccess,
    deviceOnly,
    setAppId,
    setTargetId,
  ]);
  useEffect(() => {
    if (!draftRestored || targetId || !targets.data || newBrowserOpen) return;
    const available = targets.data.targetOptions.filter(
      (target) => !deviceOnly || target.kind === "device",
    );
    const preferred = available.length === 1 ? available[0] : undefined;
    if (preferred) setTargetId(preferred.targetId);
  }, [draftRestored, targetId, targets.data, newBrowserOpen, deviceOnly, setTargetId]);
  useEffect(() => {
    if (!draftRestored) return;
    void Promise.resolve(
      platform.storage.set(NEW_TEST_DRAFT_KEY, JSON.stringify({ appId, targetId })),
    );
  }, [appId, draftRestored, platform, targetId]);
}
