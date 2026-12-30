import { useRecordingActivity } from "./use-recording-activity";
import { useRouteContext } from "@tanstack/react-router";
import { useEffect, useRef, useState, type RefObject } from "react";
import type { LiveTargetSession } from "../data/live-target-session";
import {
  appendRecordingMutation,
  dispatchRecordingInput,
  mergeHydratedRecordingLedger,
  parseRecordingLedger,
  recordingInputRecoveryMessage,
  recordingLedgerStorageKey,
  recordingRecoveryBlocksSend,
  reconcileRecordingMutationAuthoritatively,
  refreshRecordingEvidence,
  resolveRecordingMutation,
  serializeRecordingLedger,
  unresolvedRecordingMutation,
  type RecordingInputOutcome,
  type RecordingObservedEffect,
  type RecordingRecoveryLedger,
} from "../data/recording-input-outcome";
import { refreshRecording } from "../data/recording-queries";
import { useRecordingInputReceipt } from "./use-recording-input-receipt";
import { prepareRecordingStop, recordingStopBlockedReason } from "../data/recording-stop-state";
import type { AuthoringTarget } from "@relay/protocol";
import { recordingObservation } from "../data/recording-observation";

export function useRecordingInputs({
  workflowId,
  selectedTarget,
  liveSession,
  canRecord,
  onConfirmed,
}: {
  workflowId: string;
  selectedTarget?: AuthoringTarget;
  liveSession: RefObject<LiveTargetSession | undefined>;
  canRecord: boolean;
  onConfirmed(): void;
}) {
  const { productService, platform, queryClient } = useRouteContext({ from: "__root__" });
  const selectedTargetId = selectedTarget?.targetId;
  const [liveIssue, setLiveIssue] = useState<string>();
  const [recoveryKind, setRecoveryKind] = useState<RecordingInputOutcome["kind"]>("confirmed");
  const activity = useRecordingActivity();
  const recordingLedger = useRef<RecordingRecoveryLedger>({ mutations: [] });

  async function refresh() {
    await refreshRecording(queryClient, productService, workflowId);
  }

  useRecordingInputReceipt({
    failure: unresolvedRecordingMutation(recordingLedger.current, "unknown"),
    workflowId,
    target: selectedTarget,
    service: productService,
    onConfirmed: async (failure, isCurrent) => {
      if (!failure.mutationId) return;
      const refreshed = await refreshRecordingEvidence({
        refresh,
        mutationId: failure.mutationId,
      });
      const latest = unresolvedRecordingMutation(recordingLedger.current, "unknown");
      if (!isCurrent() || latest !== failure) return;
      persistLedger(
        resolveRecordingMutation(recordingLedger.current, failure.mutationId, refreshed),
      );
      setRecoveryKind(refreshed.kind);
      setLiveIssue(recordingInputRecoveryMessage(refreshed));
      onConfirmed();
    },
  });

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const projection = parseRecordingLedger(
        await Promise.resolve(platform.storage.get(recordingLedgerStorageKey(workflowId))),
      );
      const health =
        productService.inspectTargetHealth && selectedTarget
          ? await productService.inspectTargetHealth(selectedTarget.targetId).catch(() => undefined)
          : undefined;
      if (cancelled) return;
      const view = mergeHydratedRecordingLedger({
        stored: projection,
        inMemory: recordingLedger.current,
        ...(health ? { health } : {}),
      });
      persistLedger(view.ledger);
      setRecoveryKind(view.recoveryKind);
      if (view.issue) setLiveIssue(view.issue);
    })();
    return () => {
      cancelled = true;
    };
  }, [platform, productService, selectedTargetId, workflowId]);

  function persistLedger(ledger: RecordingRecoveryLedger): void {
    recordingLedger.current = ledger;
    void platform.storage.set(
      recordingLedgerStorageKey(workflowId),
      serializeRecordingLedger(ledger),
    );
  }

  function rememberOutcome(outcome: RecordingInputOutcome) {
    persistLedger(appendRecordingMutation(recordingLedger.current, outcome));
    setRecoveryKind(outcome.kind);
    const recovery = recordingInputRecoveryMessage(outcome);
    setLiveIssue(recovery);
  }

  function sendLiveInput(
    input: Parameters<LiveTargetSession["input"]>[0],
    beforeDispatch: () => void,
  ): Promise<boolean> {
    return activity.send(async () => {
      if (recordingRecoveryBlocksSend(recordingLedger.current)) {
        const unresolved =
          unresolvedRecordingMutation(recordingLedger.current, "unknown") ??
          unresolvedRecordingMutation(recordingLedger.current, "refresh-failed");
        setRecoveryKind(unresolved?.kind ?? "unknown");
        const message =
          "An earlier interaction is still unconfirmed. Observe the app before sending more input.";
        setLiveIssue(
          (unresolved ? recordingInputRecoveryMessage(unresolved) : undefined) ?? message,
        );
        return {
          kind: "unknown" as const,
          mutationId: unresolved?.mutationId,
          message,
        };
      }
      beforeDispatch();
      const outcome = await dispatchRecordingInput({
        ledger: recordingLedger.current,
        preflight: () => {
          if (!canRecord) {
            return { ok: false, message: "Relay is not ready to record." };
          }
          if (!liveSession.current) {
            return { ok: false, message: "The live view is still connecting." };
          }
          return { ok: true };
        },
        send: () => liveSession.current!.input(input),
        refresh,
      });
      rememberOutcome(outcome);
      if (outcome.kind === "confirmed") onConfirmed();
      return outcome;
    });
  }

  async function observeLastUnknownMutation(observed: RecordingObservedEffect) {
    const unresolved = unresolvedRecordingMutation(recordingLedger.current, "unknown");
    if (!unresolved?.mutationId) return;
    if (!productService.reconcileInput || !selectedTarget) {
      setLiveIssue("Relay cannot record this observation on the Device.");
      return;
    }
    try {
      const connection = await platform.getServerConnection?.();
      persistLedger(
        await reconcileRecordingMutationAuthoritatively({
          ledger: recordingLedger.current,
          mutationId: unresolved.mutationId,
          observed,
          authority: {
            platform: selectedTarget.platform,
            // A signed-in browser tracks its inputs under that login's key.
            serial:
              selectedTarget.kind === "browser" && selectedTarget.authenticationFixtureId
                ? `${selectedTarget.targetId}#${selectedTarget.authenticationFixtureId}`
                : selectedTarget.targetId,
            ...(connection?.actorId ? { actor: connection.actorId } : {}),
            reconcile: (input) => productService.reconcileInput!(input),
            ...(productService.fetchReconcileReceipt
              ? { fetchReceipt: (input) => productService.fetchReconcileReceipt!(input) }
              : {}),
          },
        }),
      );
      const resolved = recordingLedger.current.mutations.find(
        (mutation) => mutation.mutationId === unresolved.mutationId,
      );

      const feedback = recordingObservation(resolved);
      setRecoveryKind(feedback.kind);
      setLiveIssue(feedback.issue);
    } catch (error) {
      setLiveIssue(
        error instanceof Error && error.message.trim()
          ? error.message
          : "Relay could not record that observation on the Device.",
      );
    }
  }

  async function recoverRecordingRefreshOnly() {
    const unresolved = unresolvedRecordingMutation(recordingLedger.current, "refresh-failed");
    if (!unresolved?.mutationId) return;
    const recovered = await refreshRecordingEvidence({
      mutationId: unresolved.mutationId,
      refresh,
    });
    persistLedger(
      resolveRecordingMutation(recordingLedger.current, unresolved.mutationId, recovered),
    );
    setRecoveryKind(recovered.kind);
    const recovery = recordingInputRecoveryMessage(recovered);
    setLiveIssue(recovery);
  }

  function stopAfterInputDrain(stop: () => Promise<unknown>) {
    void activity.stop(async (outcome) => {
      try {
        const blocked = await prepareRecordingStop({
          outcome,
          ledger: () => recordingLedger.current,
          refreshOnly: recoverRecordingRefreshOnly,
          inspect: () => refreshRecording(queryClient, productService, workflowId),
        });
        if (blocked) {
          setLiveIssue(blocked);
          return;
        }
        await stop();
      } catch (error) {
        setLiveIssue(
          error instanceof Error ? error.message : "Could not check the recording before stopping.",
        );
      }
    });
  }

  return {
    activity,
    liveIssue,
    recoveryKind,
    failure: unresolvedRecordingMutation(recordingLedger.current, "unknown"),
    stopBlockedReason: recordingStopBlockedReason(recordingLedger.current),
    observe: (observed: RecordingObservedEffect) =>
      activity.recover(() => observeLastUnknownMutation(observed)),
    refresh: () => void activity.recover(recoverRecordingRefreshOnly),
    sendLiveInput,
    stopAfterInputDrain,
  };
}
