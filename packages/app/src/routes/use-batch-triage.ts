import { useMutation } from "@tanstack/react-query";
import { useRouteContext } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import {
  batchReviewNotesKey,
  parseBatchReviewNotes,
  type BatchReviewNote,
} from "../data/batch-review-notes";
import { batchTriageKeyboardCommand, batchTriageMutation } from "./batch-triage";

export function useBatchTriage(
  batchId: string,
  selectedCaseIds: string[],
  refreshBatch: () => Promise<void>,
) {
  const { runAcrossService, platform } = useRouteContext({ from: "__root__" });
  const [actorId, setActorId] = useState<string>();
  const [noteOpen, setNoteOpen] = useState(false);
  const [notes, setNotes] = useState<readonly BatchReviewNote[]>([]);
  const triage = useMutation({
    mutationFn: (input: Parameters<typeof runAcrossService.triage>[1]) =>
      runAcrossService.triage(batchId, input),
    onSuccess: () => refreshBatch(),
  });
  useEffect(() => {
    void Promise.resolve(platform.getServerConnection?.()).then((connection) => {
      if (connection?.actorId) setActorId(connection.actorId);
    });
  }, [platform]);
  useEffect(() => {
    void Promise.resolve(platform.storage.get(batchReviewNotesKey(batchId)))
      .then((raw) => setNotes(parseBatchReviewNotes(raw)))
      .catch(() => setNotes([]));
  }, [batchId, platform]);
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const command = batchTriageKeyboardCommand({
        key: event.key,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        repeat: event.repeat,
        defaultPrevented: event.defaultPrevented,
        isComposing: event.isComposing,
        overlayOpen: noteOpen,
        pending: triage.isPending,
        target: event.target,
        selectedCaseIds,
        actorId,
      });
      if (!command) return;
      event.preventDefault();
      if (command.kind === "note") {
        setNoteOpen(true);
        return;
      }
      const mutation = batchTriageMutation(command);
      if (mutation) triage.mutate(mutation);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [actorId, noteOpen, selectedCaseIds, triage]);
  return { triage, notes, setNotes, noteOpen, setNoteOpen, actorId };
}
