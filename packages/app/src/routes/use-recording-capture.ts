import type { RecordingCondition } from "../data/recording-product-service";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate, useRouteContext } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { recordingQueryKeys, refreshRecording } from "../data/recording-queries";
import { clearWorkflowPointerIfCurrent, writeWorkflowPointer } from "../data/workflow-pointer";
import { useRecordingConditionRecovery } from "./use-recording-condition-recovery";

type CaptureAction =
  | { action: "full-page" }
  | { action: "recover" }
  | { action: "checkpoint"; label?: string }
  | { action: "condition"; condition: RecordingCondition }
  | { action: "stop" }
  | { action: "cancel" };

export function useRecordingCapture(workflowId: string) {
  const { productService, platform, queryClient } = useRouteContext({ from: "__root__" });
  const navigate = useNavigate();
  const [checkpointOpen, setCheckpointOpen] = useState(false);
  const [conditionOpen, setConditionOpen] = useState(false);
  const [checkpointLabel, setCheckpointLabel] = useState("");

  const recording = useQuery({
    queryKey: recordingQueryKeys.workflow(workflowId),
    queryFn: () => productService.inspect(workflowId),
    staleTime: 0,
    // Focus can return while native input or a capture is being committed.
    // Those operations explicitly refresh once their durable result exists.
    refetchOnWindowFocus: false,
    refetchInterval: (query) =>
      query.state.data?.snapshot?.progress.label === "Finishing interaction…" ? 750 : false,
  });

  useEffect(() => {
    void writeWorkflowPointer(platform, workflowId).then(() => {
      queryClient.setQueryData<string | null>(recordingQueryKeys.pointer, workflowId);
      queryClient.setQueryData<string | null>(recordingQueryKeys.reconciledPointer, workflowId);
    });
  }, [platform, queryClient, workflowId]);

  const action = useMutation({
    mutationFn: async (intent: CaptureAction) => {
      if (intent.action === "recover") {
        const sessionId = recording.data?.snapshot?.authoring?.sessionId;
        if (!sessionId || !productService.recoverForReview)
          throw new Error("The saved recording is unavailable.");
        return productService.recoverForReview(sessionId);
      }
      if (intent.action === "full-page") {
        if (!productService.captureFullPage) throw new Error("Full-page capture is unavailable.");
        return productService.captureFullPage();
      }
      if (intent.action === "checkpoint") return productService.checkpoint(intent.label);
      if (intent.action === "condition") {
        if (!productService.recordCondition) throw new Error("Waits are unavailable here.");
        const result = await productService.recordCondition(intent.condition);
        // A command can return an unsuccessful outcome while a later inspection
        // is healthy. Keep that outcome in the form; inspection is not proof
        // that the requested condition was recorded.
        if (result.recovery) throw Object.assign(new Error(result.recovery.title), result.recovery);
        return result;
      }
      if (intent.action === "cancel") {
        if (!productService.cancel) throw new Error("Cancel recording is unavailable.");
        return productService.cancel();
      }
      return productService.stop();
    },
    onError: async (_error, intent) => {
      if (intent.action === "condition")
        await refreshRecording(queryClient, productService, workflowId).catch(() => undefined);
    },
    onSuccess: async (_state, intent) => {
      const canonical = await refreshRecording(queryClient, productService, workflowId);
      if (canonical.recovery) return;
      action.reset();
      if (intent.action === "cancel" && canonical.snapshot?.stage === "cancelled") {
        await clearWorkflowPointerIfCurrent(platform, workflowId);
        queryClient.setQueryData(recordingQueryKeys.pointer, null);
        queryClient.setQueryData(recordingQueryKeys.reconciledPointer, null);
        await navigate({
          to: "/tests",
          search: canonical.snapshot.frozen?.appMapId
            ? { app: canonical.snapshot.frozen.appMapId }
            : {},
        });
        return;
      }
      if (intent.action === "checkpoint") {
        setCheckpointLabel("");
        setCheckpointOpen(false);
      }
      if (intent.action === "condition") setConditionOpen(false);
      if (intent.action === "stop" && canonical.snapshot?.stage === "reviewing") {
        // Review is a mode of this recording document, not a different
        // application: keep the recording-owned URL through record → stop →
        // review so the identity the user is looking at never churns.
        await navigate({
          to: "/recordings/$recordingId/review",
          params: { recordingId: workflowId },
        });
      }
    },
  });

  useEffect(() => {
    if (
      !action.isPending &&
      action.data?.recovery &&
      recording.data &&
      !recording.data.recovery &&
      !recording.isError &&
      recording.dataUpdatedAt > action.submittedAt
    )
      action.reset();
  }, [
    action.isPending,
    action.data,
    action.submittedAt,
    action.reset,
    recording.data,
    recording.dataUpdatedAt,
    recording.isError,
  ]);

  const snapshot = recording.data?.snapshot;
  const conditionUnconfirmed = useRecordingConditionRecovery({
    action,
    recording: recording.data,
    workflowId,
    service: productService,
    queryClient,
  });
  const captureReady =
    recording.data?.status === "recording" && !recording.data.recovery && !conditionUnconfirmed;
  const previewAvailable = Boolean(
    snapshot &&
    snapshot.stage !== "cancelled" &&
    (snapshot.frozen?.target || recording.data?.selectedTarget || snapshot.review?.actionCount),
  );
  const allowed = new Set(captureReady ? (snapshot?.allowedNextActions ?? []) : []);
  const recordedActions = snapshot?.review?.actions ?? [];

  useEffect(() => {
    if (recording.data?.recovery || recording.error) return;
    if (snapshot?.stage !== "reviewing" && snapshot?.stage !== "committed") return;
    void navigate({
      to: "/recordings/$recordingId/review",
      params: { recordingId: workflowId },
      replace: true,
    });
  }, [navigate, recording.data?.recovery, recording.error, snapshot?.stage, workflowId]);

  useEffect(() => {
    if (snapshot?.stage !== "cancelled") return;
    void clearWorkflowPointerIfCurrent(platform, workflowId).then((cleared) => {
      if (cleared) {
        queryClient.setQueryData<string | null>(recordingQueryKeys.pointer, null);
        queryClient.setQueryData<string | null>(recordingQueryKeys.reconciledPointer, null);
      }
      // A failed preparation also cancels its native session. Keep its cause
      // visible instead of treating that cleanup as a person cancelling.
      if (snapshot.phase === "failed") return;
      void navigate({
        to: "/tests",
        search: snapshot.frozen?.appMapId ? { app: snapshot.frozen.appMapId } : {},
      });
    });
  }, [
    navigate,
    platform,
    queryClient,
    snapshot?.stage,
    snapshot?.phase,
    snapshot?.frozen?.appMapId,
    workflowId,
  ]);

  return {
    recording,
    action,
    checkpointOpen,
    setCheckpointOpen,
    conditionOpen,
    setConditionOpen,
    checkpointLabel,
    setCheckpointLabel,
    snapshot,
    conditionUnconfirmed,
    captureReady,
    previewAvailable,
    allowed,
    recordedActions,
  };
}
