import { useRecordingInputs } from "./use-recording-inputs";
import { useRecordingCapture } from "./use-recording-capture";
import { RecordingUnavailable } from "./recording-unavailable";
import { ScanLine } from "lucide-react";
import { AuthoringWorkspace } from "./authoring-workspace";
import { RecordTestHeader } from "./record-test-header";
import { RecordingScreenCapture } from "./recording-screen-capture";
import {
  RecordingCondition as RecordingConditionDialog,
  conditionFailureMessage,
} from "./recording-condition";
import { RecordingTimelineSidebar } from "./recording-timeline-sidebar";
/** @jsxImportSource react */
import { Button } from "@relay/ui-react/components/button";

import { getRouteApi, useNavigate, useRouteContext } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { useRecordingLivePreview } from "./recording-live-preview";
import { LiveTargetCanvas } from "./live-target-canvas";
import { PageLoading, ReconnectLiveViewButton, targetLabel } from "./recording-shared";
import { TalkBackModeSelect, TalkBackOverlay, useTalkBackReview } from "./talkback-review-panel";
import { currentAccessibilityInspection } from "../data/talkback-overlay";
import { useTargetPresentation } from "./use-target-presentation";
import { useSuggestedCheck } from "./use-suggested-check";

const recordingRouteApi = getRouteApi("/recordings/$recordingId");

/** The recording-owned route is used while a new Test has no Test ID yet. It
 * intentionally shares the exact recorder workspace with true Test recording
 * instead of teaching two route-specific UIs the same workflow behavior. */
export function RecordingPage() {
  const { recordingId } = recordingRouteApi.useParams();
  return <RecordingWorkspace workflowId={recordingId} />;
}

function RecordingWorkspace({ workflowId }: { workflowId: string }) {
  const { productService, platform } = useRouteContext({ from: "__root__" });
  const navigate = useNavigate();
  const {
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
  } = useRecordingCapture(workflowId);
  const [exitOpen, setExitOpen] = useState(false);
  const [talkBackRefresh, setTalkBackRefresh] = useState(0);
  // React Query retains errors for the existing action-specific recovery UI.
  function mutate(intent: Parameters<typeof action.mutate>[0]) {
    return action.mutateAsync(intent).catch(() => undefined);
  }
  function capture(intent: Exclude<Parameters<typeof action.mutate>[0], { action: "stop" }>) {
    void activity.capture(() => mutate(intent));
  }

  function saveCheckpoint(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (liveToolsDisabled || !allowed.has("checkpoint")) return;
    capture({
      action: "checkpoint",
      ...(checkpointLabel.trim() ? { label: checkpointLabel.trim() } : {}),
    });
  }

  const selectedTarget = recording.data?.selectedTarget ?? snapshot?.frozen?.target;
  const selectedTargetId = selectedTarget?.targetId;
  const talkBack = useTalkBackReview({
    enabled: Boolean(selectedTargetId) && selectedTarget?.kind !== "browser",
    serial: selectedTargetId,
    capture: productService.reviewTalkBack,
    refreshKey: talkBackRefresh * 2 + Number(conditionOpen),
    platform,
  });
  const {
    liveCanvas,
    liveSession,
    liveStatus,
    browserContext,
    browserAccessibility,
    previewIssue,
    reconnect,
  } = useRecordingLivePreview({
    enabled: previewAvailable,
    selectedTarget,
    createLiveTarget: productService.liveTarget,
    inspectAccessibility: talkBack.on && !action.isPending,
  });
  const inputs = useRecordingInputs({
    workflowId,
    selectedTarget,
    liveSession,
    canRecord: allowed.has("record"),
    onConfirmed: () => setTalkBackRefresh((count) => count + 1),
  });
  const { activity, recoveryKind, liveIssue } = inputs;
  const liveToolsDisabled =
    liveStatus !== "streaming" ||
    action.isPending ||
    activity.busy ||
    recoveryKind === "unknown" ||
    conditionUnconfirmed;
  // Browser inspection belongs to the exact frame/page/sequence on screen;
  // a separate SDK snapshot reports content extents, not the video viewport.
  const inspection =
    selectedTarget?.kind === "browser"
      ? currentAccessibilityInspection(talkBack.on ? browserAccessibility : undefined)
      : talkBack.inspection;
  const targetPresentation = useTargetPresentation(productService, selectedTarget);

  const checks = useSuggestedCheck(
    inspection,
    recordedActions.length,
    browserContext?.pageUrl,
    talkBack.on && liveStatus === "streaming",
    !liveToolsDisabled &&
      allowed.has("checkpoint") &&
      Boolean(productService.recordCondition) &&
      !conditionOpen,
    (condition) => capture({ action: "condition", condition }),
  );
  const stopBlockedReason = snapshot?.stage === "failed" ? undefined : inputs.stopBlockedReason;
  function stopAfterInputDrain() {
    if (allowed.has("stop") && !action.isPending)
      inputs.stopAfterInputDrain(() => mutate({ action: "stop" }));
  }

  return (
    <section className="grid h-full min-h-0 grid-rows-[auto_minmax(0,1fr)] overflow-hidden bg-card">
      <RecordTestHeader
        open={exitOpen}
        onOpenChange={setExitOpen}
        interrupted={Boolean(recording.isError || recording.data?.recovery)}
        cancelDisabled={action.isPending || activity.busy || !productService.cancel}
        stopDisabled={
          (!allowed.has("stop") &&
            !(snapshot?.stage === "failed" && productService.recoverForReview)) ||
          action.isPending ||
          !activity.canStop ||
          Boolean(stopBlockedReason)
        }
        stopBlockedReason={stopBlockedReason}
        failed={snapshot?.stage === "failed"}
        pending={action.isPending}
        stopping={activity.stopping}
        onLeave={() =>
          void navigate({
            to: "/tests",
            search: snapshot?.frozen?.appMapId ? { app: snapshot.frozen.appMapId } : {},
          })
        }
        onCancel={() => {
          setExitOpen(false);
          capture({ action: "cancel" });
        }}
        onStop={() =>
          snapshot?.stage === "failed" ? capture({ action: "recover" }) : stopAfterInputDrain()
        }
      />

      <div className="flex min-h-0 flex-col overflow-auto">
        {recording.isPending ? <PageLoading label="Restoring the recording…" /> : null}
        {(recording.isError || recording.data?.recovery) && !previewAvailable ? (
          <RecordingUnavailable
            recovery={recording.data?.recovery}
            failedTarget={snapshot?.phase === "failed" ? snapshot.frozen?.target : undefined}
            refreshing={recording.isFetching}
            onRefresh={() => void recording.refetch()}
          />
        ) : null}

        {!recording.isPending && snapshot && previewAvailable ? (
          <AuthoringWorkspace
            tools={
              <RecordingTimelineSidebar
                supportsChecks={Boolean(productService.recordCondition)}
                captureReady={captureReady}
                recoveryKind={recoveryKind}
                liveIssue={liveIssue}
                failure={inputs.failure}
                liveInputBusy={activity.busy || action.isPending}
                canRecord={allowed.has("record")}
                onObserve={inputs.observe}
                onRefresh={inputs.refresh}
                recordingError={recording.error}
                actionError={
                  conditionOpen && action.variables?.action === "condition"
                    ? undefined
                    : action.error
                }
                recovery={action.data?.recovery ?? recording.data?.recovery}
                onRetry={() => void recording.refetch()}
                retrying={recording.isFetching}
                checking={action.isPending || snapshot?.progress.label === "Finishing interaction…"}
                recordedActions={recordedActions}
                suggestion={checks.suggestion}
              />
            }
            stage={
              <div
                className="grid h-full min-h-0 w-full grid-rows-[minmax(0,1fr)] overflow-hidden"
                aria-label="Recording stage"
              >
                {selectedTarget ? (
                  <>
                    <LiveTargetCanvas
                      canvasRef={liveCanvas}
                      status={liveStatus}
                      issue={previewIssue ?? (recoveryKind === "unknown" ? undefined : liveIssue)}
                      recoveryAction={
                        <ReconnectLiveViewButton
                          disabled={activity.busy || action.isPending}
                          onClick={reconnect}
                        />
                      }
                      busy={activity.busy || action.isPending || !allowed.has("record")}
                      busyLabel={
                        action.isPending && action.variables?.action === "stop"
                          ? "Finishing recording…"
                          : undefined
                      }
                      targetTitle={
                        targetLabel(targetPresentation.data?.[0] ?? selectedTarget).title
                      }
                      targetDetail={
                        targetLabel(targetPresentation.data?.[0] ?? selectedTarget).detail
                      }
                      browserContext={browserContext}
                      directBrowser={selectedTarget.kind === "browser"}
                      showTargetDetails={false}
                      targetPlatform={selectedTarget?.platform}
                      helpText=""
                      inputEnabled={!activity.stopping}
                      send={(input) => inputs.sendLiveInput(input, checks.remember)}
                      overlay={
                        talkBack.on && talkBack.mode !== "off" ? (
                          <TalkBackOverlay
                            canvasRef={liveCanvas}
                            items={inspection.overlayItems}
                            bounds={inspection.bounds}
                            mode={talkBack.mode}
                          />
                        ) : null
                      }
                      toolbar={
                        <>
                          <TalkBackModeSelect
                            mode={talkBack.mode}
                            loading={talkBack.loading}
                            disabled={liveToolsDisabled}
                            onModeChange={(mode) => talkBack.setMode(mode)}
                          />
                          {selectedTarget.kind === "device" && productService.captureFullPage ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              title="Capture the scrollable page and return to this position"
                              disabled={!allowed.has("record") || liveToolsDisabled}
                              onClick={() => capture({ action: "full-page" })}
                            >
                              <ScanLine className="size-4" aria-hidden="true" />
                              {action.isPending && action.variables?.action === "full-page"
                                ? "Capturing…"
                                : "Full page"}
                            </Button>
                          ) : null}
                          {productService.recordCondition ? (
                            <RecordingConditionDialog
                              open={conditionOpen}
                              onOpenChange={setConditionOpen}
                              disabled={!allowed.has("checkpoint") || liveToolsDisabled}
                              pending={action.isPending && action.variables?.action === "condition"}
                              error={
                                action.isError && action.variables?.action === "condition"
                                  ? conditionFailureMessage(
                                      action.variables.condition,
                                      action.error,
                                    )
                                  : undefined
                              }
                              suggestions={checks.text}
                              onSubmit={(condition) => capture({ action: "condition", condition })}
                            />
                          ) : null}
                          <RecordingScreenCapture
                            open={checkpointOpen}
                            onOpenChange={setCheckpointOpen}
                            disabled={!allowed.has("checkpoint") || liveToolsDisabled}
                            pending={action.isPending}
                            label={checkpointLabel}
                            onLabelChange={setCheckpointLabel}
                            onSubmit={saveCheckpoint}
                          />
                        </>
                      }
                    />
                  </>
                ) : null}
              </div>
            }
          />
        ) : null}
      </div>
    </section>
  );
}
