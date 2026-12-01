import { RecordingSaveProgress } from "./recording-save-progress";
import { RecordingReviewStatus } from "./recording-review-status";
import { RecordingReviewActions } from "./recording-review-actions";
import {
  blocksReview,
  reviewEditIntent,
  unsavedDraftInstructionProblem,
  type ReviewTransitionIntent,
} from "./recording-review-state";

import { AuthoringHeader } from "./authoring-header";
import { RecordingReviewLayout } from "./recording-review-layout";
import { RecordingTrimPanel } from "./recording-trim-panel";
/** @jsxImportSource react */
import { EditorSaveStatus } from "../components/editor-save-status";
import { WorkbenchPage } from "../components/page-layout";
import type { AuthoringRecordingEdit } from "@relay/protocol";
import { Field, FieldDescription, FieldLabel } from "@relay/ui-react/components/field";
import { Button } from "@relay/ui-react/components/button";
import { Input } from "@relay/ui-react/components/input";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate, useParams, useRouteContext } from "@tanstack/react-router";
import { ChevronLeft } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { recordingQueryKeys } from "../data/recording-queries";
import {
  foldRecordingIntoTest,
  forgetRecordingInto,
  readRecordingInto,
} from "../data/record-into-test";
import { clearWorkflowPointerIfCurrent } from "../data/workflow-pointer";
import { PageLoading, targetLabel } from "./recording-shared";
import { RecordingActionsPanel } from "./recording-review-panels";
import { useRecordingReviewEvidence } from "./use-recording-review-evidence";
import {
  RecordingReviewProblem,
  useReviewInstruction,
  useReviewSelection,
  useReviewStatusRecovery,
} from "./recording-replay-feedback";
import { reviewPersistence } from "../data/recording-review-persistence";
import { useRecordingNameDraft } from "../data/use-recording-name-draft";
import {
  RecordingReviewInspector,
  RecordingStepTitleField,
  stepTargetPicking,
} from "./recording-review-inspector";
import { RecordingStepMenu } from "./recording-step-menu";
import { reviewActionCopy } from "./recording-review-presentation";
import { RecordingReviewStage } from "./recording-review-stage";
import {
  reviewRequestProblem,
  reviewStatusRetry,
  reviewTransitionConfirmed,
  refreshRecordingReview,
} from "./recording-review-error";

export function ReviewRecordingPage({
  recordingId: recordingIdProp,
}: { recordingId?: string } = {}) {
  const params = useParams({ strict: false }) as { recordingId?: string };
  const recordingId = recordingIdProp ?? params.recordingId ?? "";
  return <RecordingReviewDocument key={recordingId} recordingId={recordingId} />;
}

function RecordingReviewDocument({ recordingId }: { recordingId: string }) {
  const { productService, platform, queryClient, testEditorService } = useRouteContext({
    from: "__root__",
  });
  const navigate = useNavigate();
  const workflowId = recordingId;
  const into = useQuery({
    queryKey: ["recording-into", recordingId],
    queryFn: async () => (await readRecordingInto(platform, recordingId)) ?? null,
    staleTime: Infinity,
  });
  const fold = useMutation({
    mutationFn: async (recordedTestId: string) => {
      const target = into.data!;
      const firstStepId = await foldRecordingIntoTest(testEditorService, {
        recordedTestId,
        into: target,
      });
      await forgetRecordingInto(platform, recordingId);
      await queryClient.invalidateQueries({ queryKey: ["test-editor", target.testId] });
      await queryClient.invalidateQueries({ queryKey: ["catalog", "tests"] });
      return { testId: target.testId, firstStepId };
    },
    onSuccess: ({ testId, firstStepId }) =>
      void navigate({
        to: "/tests/$testId",
        params: { testId },
        search: firstStepId ? { step: firstStepId } : {},
        replace: true,
      }),
  });
  const nameDraftKey = `recordingName:${workflowId}`;
  const [selectedActionIds, setSelectedActionIds] = useState<readonly string[]>([]);
  const [preferredEvidenceRole, setEvidenceRole] = useState<"entrance" | "exit">("entrance");
  const [selectedEvidenceId, setSelectedEvidenceId] = useState<string>();
  const [trimStartMs, setTrimStartMs] = useState(0);
  const [trimEndMs, setTrimEndMs] = useState(0);
  const [undoStack, setUndoStack] = useState<readonly number[]>([]);
  const [redoStack, setRedoStack] = useState<readonly number[]>([]);
  const [trimOpen, setTrimOpen] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const historyInitialized = useRef(false);
  const [savePhase, setSavePhase] = useState<"checking" | "saving">();
  const { beginDraftSave, clearDraftSave, inspectRecovered } = useReviewStatusRecovery(workflowId);
  const recording = useQuery({
    queryKey: recordingQueryKeys.workflow(workflowId),
    queryFn: () => productService.inspect(workflowId),
    staleTime: 0,
  });
  const transition = useMutation({
    mutationFn: async (intent: ReviewTransitionIntent) => {
      if (intent.action === "replay") return productService.replay();
      if (intent.action === "edit") return productService.edit(intent.edit);
      await nameWrites.current;
      if (!productService.save || currentRevision === undefined)
        return productService.approve(intent.testName);
      setSavePhase(runsBeforeSave ? "checking" : "saving");
      try {
        return await productService.save({
          testName: intent.testName,
          reviewRevision: currentRevision,
          ...(selectedAction && actionIntent.trim() && actionIntent.trim() !== selectedAction.intent
            ? { rename: { actionId: selectedAction.id, intent: actionIntent.trim() } }
            : {}),
          onProgress: setSavePhase,
        });
      } finally {
        setSavePhase(undefined);
      }
    },
    onSuccess: async (_state, intent) => {
      const canonical = await refreshRecordingReview(queryClient, productService, workflowId);
      if (!canonical || blocksReview(canonical)) return;
      if (intent.action === "approve" && !reviewTransitionConfirmed(_state, canonical, intent))
        return;
      if (reviewTransitionConfirmed(_state, canonical, intent)) transition.reset();
      if (intent.action === "edit") {
        const nextIds = canonical.snapshot?.review?.actions.map((action) => action.id) ?? [];
        setSelectedActionIds((current) => current.filter((id) => nextIds.includes(id)).slice(0, 1));
        if (intent.history?.kind === "new") {
          setUndoStack((current) => [...current, intent.history!.fromRevision]);
          setRedoStack([]);
        } else if (intent.history?.kind === "undo") {
          setUndoStack((current) => current.slice(0, -1));
          setRedoStack((current) => [...current, intent.history!.fromRevision]);
        } else if (intent.history?.kind === "redo") {
          setRedoStack((current) => current.slice(0, -1));
          setUndoStack((current) => [...current, intent.history!.fromRevision]);
        }
      }
      if (intent.action === "approve" && canonical.snapshot?.stage === "committed") {
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ["catalog", "tests"] }),
          queryClient.invalidateQueries({ queryKey: recordingQueryKeys.apps }),
        ]);
        await nameWrites.current.catch(() => undefined);
        await Promise.resolve(platform.storage.remove?.(nameDraftKey));
        if (await clearWorkflowPointerIfCurrent(platform, workflowId)) {
          queryClient.setQueryData<string | null>(recordingQueryKeys.pointer, null);
          queryClient.setQueryData<string | null>(recordingQueryKeys.reconciledPointer, null);
        }
      }
    },
  });

  const recoverReview = useMutation({
    mutationFn: async () => {
      const sessionId = recording.data?.snapshot?.authoring?.sessionId;
      if (!sessionId || !productService.recoverForReview)
        throw new Error("The saved steps are unavailable. Check the connection and try again.");
      return productService.recoverForReview(sessionId);
    },
    onSuccess: () => refreshRecordingReview(queryClient, productService, workflowId),
  });

  const restartEmpty = useMutation({
    mutationFn: async () => {
      if (!productService.cancel)
        throw new Error("Starting over is unavailable. Return to tests and try again.");
      const result = await productService.cancel();
      if (result.snapshot?.stage !== "cancelled")
        throw new Error("Could not close the empty recording. Try again.");
      await clearWorkflowPointerIfCurrent(platform, workflowId);
      queryClient.setQueryData(recordingQueryKeys.pointer, null);
      queryClient.setQueryData(recordingQueryKeys.reconciledPointer, null);
    },
    onSuccess: () =>
      navigate({ to: "/tests/new", search: { app: recording.data?.snapshot?.frozen?.appMapId } }),
  });

  const leaveDraft = useMutation({
    mutationFn: async () => {
      clearDraftSave();
      await nameWrites.current;
      if (pendingInstruction && !productService.saveDraft) throw unsavedDraftInstructionProblem;
      beginDraftSave(currentRevision, pendingInstruction);
      const persisted =
        productService.saveDraft && currentRevision !== undefined
          ? await productService.saveDraft({
              reviewRevision: currentRevision,
              ...(pendingInstruction ? { rename: pendingInstruction } : {}),
            })
          : await productService.inspect(workflowId);
      if (blocksReview(persisted) || !persisted.snapshot?.review)
        throw new Error("Could not confirm the saved draft. Keep this page open and try again.");
      return persisted;
    },
    onSuccess: async (persisted) => {
      await queryClient.invalidateQueries({ queryKey: recordingQueryKeys.drafts });
      await navigate({
        to: "/tests",
        search: { app: persisted.snapshot?.frozen?.appMapId, view: "drafts" },
      });
    },
  });

  const state = recording.data;
  const snapshot = state?.snapshot;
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
  const review = snapshot?.review;
  const reviewReady = Boolean(
    snapshot && !blocksReview(state) && !recording.error && !blocksReview(transition.data),
  );
  // There is no separate edit mode: once the review loads, selecting a step opens its editor.
  // It stays open (disabled) through a later status problem so unsaved text isn't hidden.
  const [reviewOpened, setReviewOpened] = useState(false);
  if (reviewReady && !reviewOpened) setReviewOpened(true);
  const editing = reviewOpened && Boolean(review);
  const allowed = new Set(reviewReady ? (snapshot?.allowedNextActions ?? []) : []);
  const canRecoverReview = Boolean(
    snapshot?.review &&
    snapshot.stage === "reviewing" &&
    snapshot.review.recovery === "observe" &&
    state?.recovery?.code === "mutation-outcome-unknown" &&
    productService.recoverForReview,
  );
  const actions = useMemo(() => review?.actions ?? [], [review?.actions]);
  const selectedActions = useMemo(
    () => actions.filter((action) => selectedActionIds.includes(action.id)),
    [actions, selectedActionIds],
  );
  const selectedAction = selectedActions.length === 1 ? selectedActions[0] : undefined;
  const [actionIntent, setActionIntent] = useReviewInstruction(selectedAction);
  const selectedIndex = selectedAction
    ? actions.findIndex((action) => action.id === selectedAction.id)
    : -1;
  const selectionIsContiguous = selectedActions.every(
    (action, index) => actions.indexOf(action) === actions.indexOf(selectedActions[0]!) + index,
  );
  const canEdit = allowed.has("edit") && !transition.isPending;
  const canApprove = allowed.has("approve") && actions.length > 0;
  const committedTestId = snapshot?.authoring?.committedTestId;
  const saved = reviewReady && snapshot?.stage === "committed";
  const {
    testName,
    setTestName,
    nameEdits,
    nameWrites,
    nameSaveState,
    setNameSaveState,
    nameSaveError,
    setNameSaveAttempt,
  } = useRecordingNameDraft({ platform, nameDraftKey, saved, snapshot });
  const persistence = reviewPersistence({
    nameSaveState,
    nameChanged: Boolean(testName.trim() && snapshot?.title && testName.trim() !== snapshot.title),
    canApprove,
    replayRequired: review?.replayRequired,
    replayOutcome: review?.latestReplay?.outcome,
    transitionPending: transition.isPending,
    leavePending: leaveDraft.isPending,
    failed: Boolean(transition.error || leaveDraft.error),
    failureDetail: leaveDraft.error ? "Could not confirm the saved draft" : undefined,
  });
  const currentRevision = review?.currentRevision;
  const pendingInstruction =
    selectedAction && actionIntent.trim() && actionIntent.trim() !== selectedAction.intent
      ? { actionId: selectedAction.id, intent: actionIntent.trim() }
      : undefined;
  const runsBeforeSave = !canApprove || Boolean(pendingInstruction);
  const runsOnSave = Boolean(
    productService.save && currentRevision !== undefined && runsBeforeSave,
  );
  const sessionId = snapshot?.authoring?.sessionId;
  const optimization = useQuery({
    queryKey: ["recording-optimization", sessionId ?? "unselected", currentRevision ?? 0],
    queryFn: () => productService.getOptimization(sessionId!),
    enabled: false,
  });
  const failedReplay = reviewReady ? review?.latestReplay?.failedAction : undefined;
  const requestProblem = reviewRequestProblem({
    inspectionError: recording.error,
    transition,
    recoveryError: recoverReview.error,
    draftError: leaveDraft.error,
    recoveryAction: state?.recovery?.action,
  });
  // Before shows where the step acted (a tap is marked on it); a step recorded without a
  // Before screen opens on After rather than on a stand-in.
  const hasMoment = (role: "entrance" | "exit") =>
    Boolean(
      selectedAction?.evidence?.some(
        (item) => item.kind === "screenshot" && item.roles.includes(role),
      ),
    );
  const otherRole = preferredEvidenceRole === "entrance" ? "exit" : "entrance";
  const evidenceRole =
    !hasMoment(preferredEvidenceRole) && hasMoment(otherRole) ? otherRole : preferredEvidenceRole;
  const evidenceView = useRecordingReviewEvidence({
    service: productService,
    sessionId,
    action: selectedAction,
    evidenceRole,
    selectedEvidenceId,
    failure: failedReplay,
  });
  const { evidencePreview, evidenceUrl, failureEvidence } = evidenceView;

  useEffect(() => {
    if (!saved) return;
    void clearWorkflowPointerIfCurrent(platform, workflowId).then((cleared) => {
      if (cleared) {
        queryClient.setQueryData<string | null>(recordingQueryKeys.pointer, null);
        queryClient.setQueryData<string | null>(recordingQueryKeys.reconciledPointer, null);
      }
    });
  }, [platform, queryClient, saved, workflowId]);

  const inspectFailedStep = useReviewSelection(
    actions,
    reviewReady ? review?.latestReplay : undefined,
    setSelectedActionIds,
    setSelectedEvidenceId,
    () => undefined,
  );
  useEffect(() => {
    if (!review?.timeline) return;
    setTrimStartMs(review.videoClip?.startMs ?? 0);
    setTrimEndMs(review.videoClip?.endMs ?? review.timeline.durationMs);
  }, [review?.currentRevision, review?.timeline, review?.videoClip]);

  useEffect(() => {
    historyInitialized.current = false;
    setUndoStack([]);
    setRedoStack([]);
  }, [workflowId]);

  useEffect(() => {
    if (historyInitialized.current || !currentRevision) return;
    historyInitialized.current = true;
    setUndoStack(Array.from({ length: Math.max(0, currentRevision - 1) }, (_, index) => index + 1));
  }, [currentRevision]);

  function edit(edit: AuthoringRecordingEdit) {
    transition.mutate(reviewEditIntent(edit, currentRevision));
  }

  function restore(kind: "undo" | "redo") {
    if (!currentRevision) return;
    const sourceRevision = (kind === "undo" ? undoStack : redoStack).at(-1);
    if (sourceRevision === undefined) return;
    transition.mutate({
      action: "edit",
      edit: { kind: "restore", sourceRevision },
      history: { kind, fromRevision: currentRevision },
    });
  }

  const targetPicking = stepTargetPicking({
    state,
    productService,
    controls: evidencePreview.data?.controls ?? [],
    previewUrl: evidenceUrl,
    onKeep: (target) =>
      selectedAction &&
      edit({
        kind: "replace",
        actionId: selectedAction.id,
        interaction: { kind: "tap", target },
      }),
  });

  function moveSelected(offset: -1 | 1) {
    if (!selectedAction || selectedIndex < 0) return;
    const destination = selectedIndex + offset;
    if (destination < 0 || destination >= actions.length) return;
    const actionIds = actions.map((action) => action.id);
    [actionIds[selectedIndex], actionIds[destination]] = [
      actionIds[destination]!,
      actionIds[selectedIndex]!,
    ];
    edit({ kind: "reorder", actionIds });
  }

  function toggleAction(actionId: string, checked: boolean) {
    setSelectedActionIds((current) =>
      checked ? [...new Set([...current, actionId])] : current.filter((id) => id !== actionId),
    );
  }

  useEffect(() => {
    if (!saved || !committedTestId || into.isPending) return;
    if (into.data) {
      if (fold.isIdle) fold.mutate(committedTestId);
      return;
    }
    void navigate({
      to: "/tests/$testId",
      params: { testId: committedTestId },
      search: { target: replayTarget?.targetId },
      replace: true,
    });
  }, [saved, committedTestId, replayTarget?.targetId, navigate, into.data, into.isPending, fold]);

  if (saved)
    return (
      <RecordingSaveProgress
        error={fold.error}
        intoName={into.data?.testName}
        retrying={fold.isPending}
        onRetry={() => {
          if (committedTestId) fold.mutate(committedTestId);
        }}
      />
    );

  const reviewStatus = (
    <RecordingReviewStatus
      canApprove={canApprove}
      runsBeforeSave={runsOnSave}
      pendingAction={transition.isPending ? transition.variables?.action : undefined}
      savePhase={savePhase}
      deviceName={replayDeviceName}
      deviceDetail={replayPresentation.data?.[0]?.detail}
      replayOutcome={review?.latestReplay?.outcome}
      verificationSource={review?.latestReplay?.source}
    />
  );
  const replayRunning =
    transition.isPending &&
    (transition.variables?.action === "replay" ||
      (transition.variables?.action === "approve" && savePhase === "checking"));

  return (
    <WorkbenchPage className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-card !p-0">
      <AuthoringHeader
        phase="review"
        back={
          reviewReady ? (
            <Button
              variant="ghost"
              size="sm"
              // Leaving keeps the recording as a draft; the label says where it goes.
              title={
                productService.saveDraft && !saved
                  ? "Keep as a draft and go back to Tests"
                  : undefined
              }
              disabled={
                transition.isPending ||
                leaveDraft.isPending ||
                nameSaveState === "saving" ||
                nameSaveState === "failed"
              }
              onClick={() => leaveDraft.mutate()}
            >
              <ChevronLeft aria-hidden="true" /> {leaveDraft.isPending ? "Saving draft…" : "Tests"}
            </Button>
          ) : null
        }
        title="Review test"
        heading={
          reviewReady && !into.data ? (
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <Field className="-ml-2.5 w-auto min-w-0 shrink flex-row items-center gap-2">
                <FieldLabel className="sr-only" htmlFor="review-test-name">
                  Test name
                </FieldLabel>
                <Input
                  id="review-test-name"
                  // Reads as the page's heading; the field chrome appears on hover and focus.
                  className="h-8 w-auto max-w-xl min-w-40 field-sizing-content border-transparent bg-transparent px-2.5 text-base font-semibold md:text-base tracking-tight hover:border-border focus-visible:border-ring dark:bg-transparent"
                  value={testName}
                  disabled={leaveDraft.isPending || transition.isPending}
                  onChange={(event) => {
                    nameEdits.current += 1;
                    setNameSaveState("dirty");
                    setTestName(event.currentTarget.value);
                  }}
                  placeholder="Name this test"
                  maxLength={160}
                  autoComplete="off"
                  spellCheck
                  required
                />
                {nameSaveError ? <FieldDescription>{nameSaveError}</FieldDescription> : null}
                {nameSaveError && nameEdits.current > 0 ? (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={nameSaveState === "saving"}
                    onClick={() => setNameSaveAttempt((value) => value + 1)}
                  >
                    Retry saving name
                  </Button>
                ) : null}
              </Field>
              {reviewStatus}
            </div>
          ) : undefined
        }
        actions={
          reviewReady ? (
            <>
              {!actions.length && productService.cancel ? (
                <Button onClick={() => restartEmpty.mutate()} disabled={restartEmpty.isPending}>
                  {restartEmpty.isPending ? "Starting over…" : "Start new recording"}
                </Button>
              ) : null}
              {restartEmpty.error ? <p role="alert">{restartEmpty.error.message}</p> : null}
              <RecordingReviewActions
                pending={transition.isPending || leaveDraft.isPending}
                canSave={
                  canApprove ||
                  Boolean(
                    productService.save &&
                    currentRevision !== undefined &&
                    allowed.has("replay") &&
                    actions.length,
                  )
                }
                canReplay={allowed.has("replay") && actions.length > 0}
                autoSave={Boolean(productService.save && currentRevision !== undefined)}
                runsBeforeSave={runsOnSave}
                saveDisabled={!into.data && !testName.trim()}
                intoTestName={into.data?.testName}
                saving={
                  transition.isPending && transition.variables?.action === "approve"
                    ? (savePhase ?? "saving")
                    : undefined
                }
                replaying={transition.isPending && transition.variables?.action === "replay"}
                deviceName={replayDeviceName}
                onSaveDraft={
                  productService.saveDraft && !saved ? () => leaveDraft.mutate() : undefined
                }
                onReplay={() => transition.mutate({ action: "replay" })}
                onSave={() =>
                  transition.mutate({
                    action: "approve",
                    testName: into.data ? `${into.data.testName} · added steps` : testName.trim(),
                  })
                }
              />

              {nameSaveState === "saving" && !transition.isPending ? (
                <EditorSaveStatus state="saving" />
              ) : null}
              {persistence.editorState === "failed" ? (
                <EditorSaveStatus state={persistence.editorState} detail={persistence.label} />
              ) : null}
            </>
          ) : undefined
        }
      >
        {reviewReady && into.data ? (
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-sm text-muted-foreground">
              These steps will be added to{" "}
              <strong className="font-medium text-foreground">{into.data.testName}</strong>.
            </p>
            {reviewStatus}
          </div>
        ) : null}
      </AuthoringHeader>

      {recording.isPending ? <PageLoading label="Loading the reviewed recording…" /> : null}
      <RecordingReviewProblem
        review={review}
        failure={failedReplay}
        canEdit={canEdit}
        onEditFailure={inspectFailedStep}
        {...requestProblem}
        recovery={
          transition.isPending || recoverReview.error
            ? undefined
            : (transition.data?.recovery ?? state?.recovery)
        }
        onRetry={reviewStatusRetry(
          recording.refetch,
          inspectRecovered,
          transition,
          leaveDraft,
          clearDraftSave,
        )}
        retrying={recording.isFetching}
        recover={
          canRecoverReview && !recording.error && !recoverReview.error
            ? { pending: recoverReview.isPending, onRecover: () => recoverReview.mutate() }
            : undefined
        }
      />

      {!recording.isPending && snapshot && review ? (
        <>
          <RecordingReviewLayout
            outline={
              <RecordingActionsPanel
                titleEditor={
                  editing && selectedAction ? (
                    <RecordingStepTitleField
                      action={selectedAction}
                      value={actionIntent}
                      onChange={setActionIntent}
                      canEdit={canEdit}
                      onEdit={edit}
                      onMove={moveSelected}
                    />
                  ) : undefined
                }
                rowTools={
                  editing && selectedAction ? (
                    <RecordingStepMenu
                      action={selectedAction}
                      title={reviewActionCopy(selectedAction).title}
                      index={selectedIndex}
                      actionCount={actions.length}
                      canEdit={canEdit}
                      onEdit={edit}
                      onMove={moveSelected}
                      target={targetPicking}
                    />
                  ) : undefined
                }
                // Under the step: only what needs attention (waits, a failed tap, a selection).
                inlineEditor={
                  editing ? (
                    <RecordingReviewInspector
                      selectedActions={selectedActions}
                      selectedAction={selectedAction}
                      canEdit={canEdit}
                      selectionIsContiguous={selectionIsContiguous}
                      failed={Boolean(
                        selectedAction && failedReplay?.actionId === selectedAction.id,
                      )}
                      onEdit={edit}
                      onSaveWait={async (edit) => {
                        const result = await transition.mutateAsync(
                          reviewEditIntent(edit, currentRevision),
                        );
                        if (blocksReview(result))
                          throw new Error("Could not save wait conditions. Try again.");
                      }}
                      target={targetPicking}
                    />
                  ) : undefined
                }
                actions={actions}
                selectedActionIds={selectedActionIds}
                optimization={{
                  isFetching: optimization.isFetching,
                  isFetched: optimization.isFetched,
                  suggestions: optimization.data?.proposal?.suggestions ?? [],
                }}
                canOptimize={Boolean(sessionId)}
                editing={editing}
                selecting={selecting}
                onSelectionModeChange={(active) => {
                  setSelecting(active);
                  if (active) setSelectedActionIds([]);
                }}
                onOptimize={() => void optimization.refetch()}
                history={{
                  canUndo: canEdit && undoStack.length > 0,
                  canRedo: canEdit && redoStack.length > 0,
                  onUndo: () => restore("undo"),
                  onRedo: () => restore("redo"),
                }}
                trim={
                  review?.timeline
                    ? { open: trimOpen, onToggle: () => setTrimOpen((open) => !open) }
                    : undefined
                }
                onSelect={(actionId) => {
                  if (selecting) toggleAction(actionId, !selectedActionIds.includes(actionId));
                  else {
                    setSelectedActionIds([actionId]);
                    setSelectedEvidenceId(undefined);
                  }
                }}
                onToggle={toggleAction}
                failedActionId={failedReplay?.actionId}
              />
            }
            stage={
              <RecordingReviewStage
                replaying={replayRunning}
                target={replayTarget}
                targetName={replayDeviceName}
                evidence={evidenceView}
                action={selectedAction}
                stepNumber={selectedIndex >= 0 ? selectedIndex + 1 : undefined}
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
              moments={actions.map((action) => ({
                id: action.id,
                label: action.intent,
                timeMs: Math.max(
                  0,
                  (action.startedAt ?? review.timeline!.startedAt) - review.timeline!.startedAt,
                ),
              }))}
              selectedId={selectedAction?.id}
              onSelect={(id) => setSelectedActionIds([id])}
              savedStartMs={review.videoClip?.startMs}
              savedEndMs={review.videoClip?.endMs}
              trimStartMs={trimStartMs}
              trimEndMs={trimEndMs}
              setTrimStartMs={setTrimStartMs}
              setTrimEndMs={setTrimEndMs}
              canEdit={canEdit}
              onApply={(fromMs, toMs) => edit({ kind: "clip", fromMs, toMs })}
            />
          ) : null}
        </>
      ) : null}
    </WorkbenchPage>
  );
}
