import {
  blocksReview,
  reviewEditIntent,
  unsavedDraftInstructionProblem,
  type ReviewTransitionIntent,
} from "./recording-review-state";
import type { AuthoringRecordingEdit } from "@relay/protocol";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate, useRouteContext } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { recordingQueryKeys } from "../data/recording-queries";
import { clearWorkflowPointerIfCurrent } from "../data/workflow-pointer";
import { useReviewInstruction, useReviewStatusRecovery } from "./recording-replay-feedback";
import { reviewPersistence } from "../data/recording-review-persistence";
import { useRecordingNameDraft } from "../data/use-recording-name-draft";
import {
  reviewRequestProblem,
  reviewTransitionConfirmed,
  refreshRecordingReview,
} from "./recording-review-error";

export function useRecordingReview(recordingId: string) {
  const { productService, platform, queryClient } = useRouteContext({
    from: "__root__",
  });
  const navigate = useNavigate();
  const workflowId = recordingId;
  const nameDraftKey = `recordingName:${workflowId}`;
  const [selectedActionIds, setSelectedActionIds] = useState<readonly string[]>([]);
  const [undoStack, setUndoStack] = useState<readonly number[]>([]);
  const [redoStack, setRedoStack] = useState<readonly number[]>([]);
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
          ...(pendingInstruction ? { rename: pendingInstruction } : {}),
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
        const { history } = intent;
        if (history?.kind === "new") {
          setUndoStack((current) => [...current, history.fromRevision]);
          setRedoStack([]);
        } else if (history?.kind === "undo") {
          setUndoStack((current) => current.slice(0, -1));
          setRedoStack((current) => [...current, history.fromRevision]);
        } else if (history?.kind === "redo") {
          setRedoStack((current) => current.slice(0, -1));
          setUndoStack((current) => [...current, history.fromRevision]);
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
  const review = snapshot?.review;
  const reviewReady = Boolean(
    snapshot && !blocksReview(state) && !recording.error && !blocksReview(transition.data),
  );
  const allowed = new Set(reviewReady ? (snapshot?.allowedNextActions ?? []) : []);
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
  const saved = reviewReady && snapshot?.stage === "committed";
  const nameDraft = useRecordingNameDraft({ platform, nameDraftKey, saved, snapshot });
  const { testName, nameWrites, nameSaveState } = nameDraft;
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

  return {
    recording,
    transition,
    recoverReview,
    restartEmpty,
    leaveDraft,
    clearDraftSave,
    inspectRecovered,
    undoStack,
    redoStack,
    savePhase,
    selectedActionIds,
    setSelectedActionIds,
    actions,
    selectedAction,
    selectedActions,
    actionIntent,
    setActionIntent,
    selectedIndex,
    selectionIsContiguous,
    canEdit,
    canApprove,
    reviewReady,
    allowed,
    saved,
    nameDraft,
    persistence,
    currentRevision,
    runsOnSave,
    sessionId,
    optimization,
    failedReplay,
    requestProblem,
    edit,
    restore,
  };
}
