import { useRecordingReview } from "./use-recording-review";
import { RecordingNameField } from "./recording-name-field";
import { RecordingSaveProgress, useSavedRecordingDestination } from "./recording-save-progress";
import { RecordingReviewStatus } from "./recording-review-status";
import { RecordingReviewActions } from "./recording-review-actions";
import { blocksReview, reviewEditIntent } from "./recording-review-state";

import { AuthoringHeader } from "./authoring-header";
import { RecordingReviewLayout } from "./recording-review-layout";
import { RecordingTrimPanel } from "./recording-trim-panel";
/** @jsxImportSource react */
import { EditorSaveStatus } from "../components/editor-save-status";
import { WorkbenchPage } from "../components/page-layout";
import { Button } from "@relay/ui-react/components/button";
import { useQuery } from "@tanstack/react-query";
import { useParams, useRouteContext } from "@tanstack/react-router";
import { ChevronLeft } from "lucide-react";
import { useEffect, useState } from "react";
import { recordingQueryKeys } from "../data/recording-queries";
import { PageLoading, targetLabel } from "./recording-shared";
import { RecordingActionsPanel } from "./recording-review-panels";
import { useRecordingReviewEvidence } from "./use-recording-review-evidence";
import { RecordingReviewProblem, useReviewSelection } from "./recording-replay-feedback";
import {
  RecordingReviewInspector,
  RecordingSelectionActions,
  RecordingStepTitleField,
  stepTargetPicking,
} from "./recording-review-inspector";
import { RecordingStepMenu } from "./recording-step-menu";
import { reviewActionCopy } from "./recording-review-presentation";
import { RecordingReviewStage } from "./recording-review-stage";
import { reviewStatusRetry } from "./recording-review-error";

export function ReviewRecordingPage({
  recordingId: recordingIdProp,
}: { recordingId?: string } = {}) {
  const params = useParams({ strict: false }) as { recordingId?: string };
  const recordingId = recordingIdProp ?? params.recordingId ?? "";
  return <RecordingReviewDocument key={recordingId} recordingId={recordingId} />;
}

function RecordingReviewDocument({ recordingId }: { recordingId: string }) {
  const { productService } = useRouteContext({ from: "__root__" });
  const session = useRecordingReview(recordingId);
  const { testName, nameSaveState } = session.nameDraft;
  const state = session.recording.data;
  const snapshot = state?.snapshot;
  const review = snapshot?.review;
  const [preferredEvidenceRole, setEvidenceRole] = useState<"entrance" | "exit">("entrance");
  const [selectedEvidenceId, setSelectedEvidenceId] = useState<string>();
  const [trimStartMs, setTrimStartMs] = useState(0);
  const [trimEndMs, setTrimEndMs] = useState(0);
  const [trimOpen, setTrimOpen] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const replayTarget = snapshot?.frozen?.target;
  const replayPresentation = useQuery({
    queryKey: recordingQueryKeys.targetPresentation(replayTarget?.targetId ?? "unselected"),
    queryFn: () => productService.presentTargets([replayTarget!]),
    enabled: Boolean(replayTarget),
    staleTime: 30_000,
  });
  const replayDeviceName = replayTarget
    ? targetLabel(replayPresentation.data?.[0] ?? replayTarget).title
    : "recorded device";
  // There is no separate edit mode: once the review loads, selecting a step opens its editor.
  // It stays open (disabled) through a later status problem so unsaved text isn't hidden.
  const [reviewOpened, setReviewOpened] = useState(false);
  if (session.reviewReady && !reviewOpened) setReviewOpened(true);
  const editing = reviewOpened && Boolean(review);
  const canRecoverReview = Boolean(
    snapshot?.review &&
    snapshot.stage === "reviewing" &&
    snapshot.review.recovery === "observe" &&
    state?.recovery?.code === "mutation-outcome-unknown" &&
    productService.recoverForReview,
  );
  const destination = useSavedRecordingDestination({
    recordingId,
    committedTestId: snapshot?.authoring?.committedTestId,
    targetId: replayTarget?.targetId,
    saved: session.saved,
  });
  const { into } = destination;
  // Before shows where the step acted (a tap is marked on it); a step recorded without a
  // Before screen opens on After rather than on a stand-in.
  const hasMoment = (role: "entrance" | "exit") =>
    Boolean(
      session.selectedAction?.evidence?.some(
        (item) => item.kind === "screenshot" && item.roles.includes(role),
      ),
    );
  const otherRole = preferredEvidenceRole === "entrance" ? "exit" : "entrance";
  const evidenceRole =
    !hasMoment(preferredEvidenceRole) && hasMoment(otherRole) ? otherRole : preferredEvidenceRole;
  const evidenceView = useRecordingReviewEvidence({
    service: productService,
    sessionId: session.sessionId,
    action: session.selectedAction,
    evidenceRole,
    selectedEvidenceId,
    failure: session.failedReplay,
  });
  const { evidencePreview, evidenceUrl, failureEvidence } = evidenceView;

  const inspectFailedStep = useReviewSelection(
    session.actions,
    session.reviewReady ? review?.latestReplay : undefined,
    session.setSelectedActionIds,
    setSelectedEvidenceId,
    () => undefined,
  );
  useEffect(() => {
    if (!review?.timeline) return;
    setTrimStartMs(review.videoClip?.startMs ?? 0);
    setTrimEndMs(review.videoClip?.endMs ?? review.timeline.durationMs);
  }, [review?.currentRevision, review?.timeline, review?.videoClip]);

  const targetPicking = stepTargetPicking({
    state,
    productService,
    controls: evidencePreview.data?.controls ?? [],
    previewUrl: evidenceUrl,
    onKeep: (target) =>
      session.selectedAction &&
      session.edit({
        kind: "replace",
        actionId: session.selectedAction.id,
        interaction: { kind: "tap", target },
      }),
  });

  function moveSelected(offset: -1 | 1) {
    if (!session.selectedAction || session.selectedIndex < 0) return;
    const destination = session.selectedIndex + offset;
    if (destination < 0 || destination >= session.actions.length) return;
    const actionIds = session.actions.map((action) => action.id);
    [actionIds[session.selectedIndex], actionIds[destination]] = [
      actionIds[destination]!,
      actionIds[session.selectedIndex]!,
    ];
    session.edit({ kind: "reorder", actionIds });
  }

  function toggleAction(actionId: string, checked: boolean) {
    session.setSelectedActionIds((current) =>
      checked ? [...new Set([...current, actionId])] : current.filter((id) => id !== actionId),
    );
  }

  if (session.saved) return <RecordingSaveProgress {...destination.progress} />;

  const reviewStatus = (
    <RecordingReviewStatus
      stepNumber={session.selectedIndex >= 0 ? session.selectedIndex + 1 : undefined}
      stepCount={session.actions.length}
      canApprove={session.canApprove}
      runsBeforeSave={session.runsOnSave}
      pendingAction={
        session.transition.isPending ? session.transition.variables?.action : undefined
      }
      savePhase={session.savePhase}
      deviceName={replayDeviceName}
      deviceDetail={replayPresentation.data?.[0]?.detail}
      replayOutcome={review?.latestReplay?.outcome}
      verificationSource={review?.latestReplay?.source}
    />
  );
  const replayRunning =
    session.transition.isPending &&
    (session.transition.variables?.action === "replay" ||
      (session.transition.variables?.action === "approve" && session.savePhase === "checking"));

  return (
    <WorkbenchPage className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-card !p-0">
      <AuthoringHeader
        phase="review"
        back={
          session.reviewReady ? (
            <Button
              variant="ghost"
              size="sm"
              // Leaving keeps the recording as a draft; the label says where it goes.
              title={
                productService.saveDraft && !session.saved
                  ? "Keep as a draft and go back to Tests"
                  : undefined
              }
              disabled={
                session.transition.isPending ||
                session.leaveDraft.isPending ||
                nameSaveState === "saving" ||
                nameSaveState === "failed"
              }
              onClick={() => session.leaveDraft.mutate()}
            >
              <ChevronLeft aria-hidden="true" />{" "}
              {session.leaveDraft.isPending ? "Saving draft…" : "Tests"}
            </Button>
          ) : null
        }
        title="Review test"
        heading={
          session.reviewReady && !into ? (
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <RecordingNameField
                nameDraft={session.nameDraft}
                disabled={session.leaveDraft.isPending || session.transition.isPending}
              />
              {reviewStatus}
            </div>
          ) : undefined
        }
        actions={
          session.reviewReady ? (
            <>
              {!session.actions.length && productService.cancel ? (
                <Button
                  onClick={() => session.restartEmpty.mutate()}
                  disabled={session.restartEmpty.isPending}
                >
                  {session.restartEmpty.isPending ? "Starting over…" : "Start new recording"}
                </Button>
              ) : null}
              {session.restartEmpty.error ? (
                <p role="alert">{session.restartEmpty.error.message}</p>
              ) : null}
              <RecordingReviewActions
                pending={session.transition.isPending || session.leaveDraft.isPending}
                canSave={
                  session.canApprove ||
                  Boolean(
                    productService.save &&
                    session.currentRevision !== undefined &&
                    session.allowed.has("replay") &&
                    session.actions.length,
                  )
                }
                canReplay={session.allowed.has("replay") && session.actions.length > 0}
                autoSave={Boolean(productService.save && session.currentRevision !== undefined)}
                runsBeforeSave={session.runsOnSave}
                saveDisabled={!into && !testName.trim()}
                intoTestName={into?.testName}
                saving={
                  session.transition.isPending && session.transition.variables?.action === "approve"
                    ? (session.savePhase ?? "saving")
                    : undefined
                }
                replaying={
                  session.transition.isPending && session.transition.variables?.action === "replay"
                }
                deviceName={replayDeviceName}
                onSaveDraft={
                  productService.saveDraft && !session.saved
                    ? () => session.leaveDraft.mutate()
                    : undefined
                }
                onReplay={() => session.transition.mutate({ action: "replay" })}
                history={
                  editing
                    ? {
                        canUndo: session.canEdit && session.undoStack.length > 0,
                        canRedo: session.canEdit && session.redoStack.length > 0,
                        onUndo: () => session.restore("undo"),
                        onRedo: () => session.restore("redo"),
                      }
                    : undefined
                }
                stepTools={
                  editing && !selecting
                    ? {
                        onSelectSeveral: () => {
                          setSelecting(true);
                          session.setSelectedActionIds([]);
                        },
                        onSuggest: () => void session.optimization.refetch(),
                        canSuggest: Boolean(session.sessionId),
                        suggesting: session.optimization.isFetching,
                        trim: review?.timeline
                          ? { open: trimOpen, onToggle: () => setTrimOpen((open) => !open) }
                          : undefined,
                      }
                    : undefined
                }
                onSave={() =>
                  session.transition.mutate({
                    action: "approve",
                    testName: into ? `${into.testName} · added steps` : testName.trim(),
                  })
                }
              />

              {nameSaveState === "saving" && !session.transition.isPending ? (
                <EditorSaveStatus state="saving" />
              ) : null}
              {session.persistence.editorState === "failed" ? (
                <EditorSaveStatus
                  state={session.persistence.editorState}
                  detail={session.persistence.label}
                />
              ) : null}
            </>
          ) : undefined
        }
      >
        {session.reviewReady && into ? (
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-sm text-muted-foreground">
              These steps will be added to{" "}
              <strong className="font-medium text-foreground">{into.testName}</strong>.
            </p>
            {reviewStatus}
          </div>
        ) : null}
      </AuthoringHeader>

      {session.recording.isPending ? <PageLoading label="Loading the reviewed recording…" /> : null}
      <RecordingReviewProblem
        review={review}
        failure={session.failedReplay}
        canEdit={session.canEdit}
        onEditFailure={inspectFailedStep}
        {...session.requestProblem}
        recovery={
          session.transition.isPending || session.recoverReview.error
            ? undefined
            : (session.transition.data?.recovery ?? state?.recovery)
        }
        onRetry={reviewStatusRetry(
          session.recording.refetch,
          session.inspectRecovered,
          session.transition,
          session.leaveDraft,
          session.clearDraftSave,
        )}
        retrying={session.recording.isFetching}
        recover={
          canRecoverReview && !session.recording.error && !session.recoverReview.error
            ? {
                pending: session.recoverReview.isPending,
                onRecover: () => session.recoverReview.mutate(),
              }
            : undefined
        }
      />

      {!session.recording.isPending && snapshot && review ? (
        <>
          {session.actions.length &&
          !session.actions.some((item) =>
            /^(?:Check “.+” is on screen|Wait until “.+” is gone .+)$/u.test(
              item.label ?? item.intent,
            ),
          ) ? (
            <p
              role="note"
              className="border-b bg-warning/10 px-5 py-2 text-sm text-warning-foreground"
            >
              No explicit text check detected. To verify the result, add a check in the test editor
              after saving.
            </p>
          ) : null}
          <RecordingReviewLayout
            outline={
              <RecordingActionsPanel
                titleEditor={
                  editing && session.selectedAction ? (
                    <RecordingStepTitleField
                      action={session.selectedAction}
                      value={session.actionIntent}
                      onChange={session.setActionIntent}
                      canEdit={session.canEdit}
                      onEdit={session.edit}
                      onMove={moveSelected}
                    />
                  ) : undefined
                }
                rowTools={
                  editing && session.selectedAction ? (
                    <RecordingStepMenu
                      action={session.selectedAction}
                      title={reviewActionCopy(session.selectedAction).title}
                      index={session.selectedIndex}
                      actionCount={session.actions.length}
                      canEdit={session.canEdit}
                      onEdit={session.edit}
                      onMove={moveSelected}
                      target={targetPicking}
                    />
                  ) : undefined
                }
                // Under the step: only what needs attention (waits, a failed tap, a selection).
                inlineEditor={
                  editing ? (
                    <RecordingReviewInspector
                      selectedAction={session.selectedAction}
                      canEdit={session.canEdit}
                      failed={Boolean(
                        session.selectedAction &&
                        session.failedReplay?.actionId === session.selectedAction.id,
                      )}
                      onEdit={session.edit}
                      onSaveWait={async (edit) => {
                        const result = await session.transition.mutateAsync(
                          reviewEditIntent(edit, session.currentRevision),
                        );
                        if (blocksReview(result))
                          throw new Error("Could not save wait conditions. Try again.");
                      }}
                      target={targetPicking}
                    />
                  ) : undefined
                }
                actions={session.actions}
                selectedActionIds={session.selectedActionIds}
                optimization={{
                  isFetching: session.optimization.isFetching,
                  isFetched: session.optimization.isFetched,
                  suggestions: session.optimization.data?.proposal?.suggestions ?? [],
                }}
                editing={editing}
                selecting={selecting}
                selectionActions={
                  <RecordingSelectionActions
                    selectedActions={session.selectedActions}
                    canEdit={session.canEdit}
                    selectionIsContiguous={session.selectionIsContiguous}
                    onEdit={session.edit}
                  />
                }
                onSelectionModeChange={setSelecting}
                onSelect={(actionId) => {
                  if (selecting)
                    toggleAction(actionId, !session.selectedActionIds.includes(actionId));
                  else {
                    session.setSelectedActionIds([actionId]);
                    setSelectedEvidenceId(undefined);
                  }
                }}
                onToggle={toggleAction}
                failedActionId={session.failedReplay?.actionId}
              />
            }
            stage={
              <RecordingReviewStage
                replaying={replayRunning}
                target={replayTarget}
                targetName={replayDeviceName}
                evidence={evidenceView}
                action={session.selectedAction}
                stepNumber={session.selectedIndex >= 0 ? session.selectedIndex + 1 : undefined}
                evidenceRole={evidenceRole}
                onEvidenceSelect={setSelectedEvidenceId}
                onShowReplayFailure={() => setSelectedEvidenceId(failureEvidence?.id)}
                onEvidenceRoleChange={(role) => {
                  setSelectedEvidenceId(undefined);
                  setEvidenceRole(role);
                }}
              />
            }
          />

          {editing && review?.timeline ? (
            <RecordingTrimPanel
              expanded={trimOpen}
              onClose={() => setTrimOpen(false)}
              durationMs={review.timeline.durationMs}
              moments={session.actions.map((action) => ({
                id: action.id,
                label: action.intent,
                timeMs: Math.max(
                  0,
                  (action.startedAt ?? review.timeline!.startedAt) - review.timeline!.startedAt,
                ),
              }))}
              selectedId={session.selectedAction?.id}
              onSelect={(id) => session.setSelectedActionIds([id])}
              savedStartMs={review.videoClip?.startMs}
              savedEndMs={review.videoClip?.endMs}
              trimStartMs={trimStartMs}
              trimEndMs={trimEndMs}
              setTrimStartMs={setTrimStartMs}
              setTrimEndMs={setTrimEndMs}
              canEdit={session.canEdit}
              onApply={(fromMs, toMs) => session.edit({ kind: "clip", fromMs, toMs })}
            />
          ) : null}
        </>
      ) : null}
    </WorkbenchPage>
  );
}
