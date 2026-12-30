import type { PhonePause } from "../components/test-editor-verification-phone";
import type { AppMapScenarioTestStep, AppMapTestStepPlacement } from "@relay/protocol";
import { useRef } from "react";
import { type EditTransaction, type StepEntry } from "../components/test-editor-step";
import { PLAIN_ENGLISH_STEP_REASON } from "../data/test-editor-product-service";
import { type PendingCheckpointDraft } from "./test-editor-route-helpers";

export function useTestStepCommands({
  pendingCheckpoint,
  setPendingCheckpoint,
  entries,
  selected,
  selectStep,
  apply,
}: {
  pendingCheckpoint: PendingCheckpointDraft | null;
  setPendingCheckpoint(value: PendingCheckpointDraft | null): void;
  entries: readonly StepEntry[];
  selected?: StepEntry;
  selectStep(id: string): void;
  apply(transaction: EditTransaction, nextSelection?: string | null): void;
}) {
  const draggedStepId = useRef<string | undefined>(undefined);
  function addStepAt(
    placement: AppMapTestStepPlacement | undefined,
    index: number,
    label: string,
    kind: "instruction" | "validation" = "instruction",
  ) {
    const id = `step-${globalThis.crypto?.randomUUID?.() ?? Date.now()}`;
    const step: AppMapScenarioTestStep =
      kind === "validation"
        ? {
            id,
            kind: "validation",
            intent: "Prove the result",
            capture: true,
            binding: {
              status: "unresolved",
              reason: PLAIN_ENGLISH_STEP_REASON,
              fromText: true,
            },
          }
        : {
            id,
            kind: "instruction",
            intent: "Describe the next action",
            binding: { status: "unresolved", reason: PLAIN_ENGLISH_STEP_REASON, fromText: true },
          };
    apply(
      {
        label,
        forward: [
          {
            kind: "step.add",
            step,
            ...(placement ? { placement } : {}),
            index,
          },
        ],
        reverse: [{ kind: "step.remove", stepId: id }],
      },
      id,
    );
  }

  function addStep() {
    addStepAt(selected?.placement, selected ? selected.index + 1 : entries.length, "Added a step");
  }

  function addVerification(binding: PhonePause) {
    const id = `step-${globalThis.crypto?.randomUUID?.() ?? Date.now()}`;
    apply(
      {
        label: "Added phone verification",
        forward: [
          {
            kind: "step.add",
            step: {
              id,
              kind: "manual",
              intent: "Verify sign-in by phone",
              capture: false,
              binding,
            },
            ...(selected?.placement ? { placement: selected.placement } : {}),
            index: selected ? selected.index + 1 : entries.length,
          },
        ],
        reverse: [{ kind: "step.remove", stepId: id }],
      },
      id,
    );
  }

  function addCheckpoint() {
    if (pendingCheckpoint) {
      selectStep(pendingCheckpoint.step.id);
      return;
    }
    const id = `step-${globalThis.crypto?.randomUUID?.() ?? Date.now()}`;
    setPendingCheckpoint({
      step: {
        id,
        kind: "validation",
        intent: "Prove the result",
        capture: true,
        binding: {
          status: "unresolved",
          reason: "Choose what Relay should prove after this step.",
        },
      },
      ...(selected?.placement ? { placement: selected.placement } : {}),
      index: selected ? selected.index + 1 : entries.length,
    });
    selectStep(id);
  }

  function addChildStep(entry: StepEntry, branch: "then" | "else" | "steps") {
    const children =
      entry.step.kind === "decision"
        ? branch === "then"
          ? entry.step.thenSteps
          : branch === "else"
            ? (entry.step.elseSteps ?? [])
            : undefined
        : entry.step.kind === "loop" && branch === "steps"
          ? entry.step.steps
          : undefined;
    if (!children) return;
    addStepAt(
      { parentStepId: entry.step.id, branch },
      children.length,
      `Added a step to the ${branch === "steps" ? "repeat" : branch} branch`,
    );
  }

  function removeStep(entry: StepEntry) {
    const nextSelection =
      entry.siblingIds[entry.index + 1] ??
      entry.siblingIds[entry.index - 1] ??
      entry.placement?.parentStepId ??
      null;
    apply(
      {
        label: `Removed ${entry.step.intent}`,
        forward: [{ kind: "step.remove", stepId: entry.step.id }],
        reverse: [
          {
            kind: "step.add",
            step: structuredClone(entry.step),
            ...(entry.placement ? { placement: entry.placement } : {}),
            index: entry.index,
          },
        ],
      },
      nextSelection,
    );
  }

  function move(entry: StepEntry, delta: -1 | 1) {
    const nextIndex = entry.index + delta;
    if (nextIndex < 0 || nextIndex >= entry.siblingIds.length) return;
    const orderedStepIds = [...entry.siblingIds];
    [orderedStepIds[entry.index], orderedStepIds[nextIndex]] = [
      orderedStepIds[nextIndex]!,
      orderedStepIds[entry.index]!,
    ];
    apply({
      label: `Moved ${entry.step.intent}`,
      forward: [
        {
          kind: "step.reorder",
          orderedStepIds,
          ...(entry.placement ? { placement: entry.placement } : {}),
        },
      ],
      reverse: [
        {
          kind: "step.reorder",
          orderedStepIds: [...entry.siblingIds],
          ...(entry.placement ? { placement: entry.placement } : {}),
        },
      ],
    });
    queueMicrotask(() => globalThis.document.getElementById(`test-step-${entry.step.id}`)?.focus());
  }

  function dropOn(target: StepEntry, after: boolean) {
    const sourceId = draggedStepId.current;
    draggedStepId.current = undefined;
    if (!sourceId || sourceId === target.step.id || !target.siblingIds.includes(sourceId)) return;
    const orderedStepIds = target.siblingIds.filter((id) => id !== sourceId);
    const targetIndex = orderedStepIds.indexOf(target.step.id);
    orderedStepIds.splice(targetIndex + (after ? 1 : 0), 0, sourceId);
    apply({
      label: "Reordered steps",
      forward: [
        {
          kind: "step.reorder",
          orderedStepIds,
          ...(target.placement ? { placement: target.placement } : {}),
        },
      ],
      reverse: [
        {
          kind: "step.reorder",
          orderedStepIds: [...target.siblingIds],
          ...(target.placement ? { placement: target.placement } : {}),
        },
      ],
    });
  }
  return {
    draggedStepId,
    addStep,
    addVerification,
    addCheckpoint,
    addChildStep,
    removeStep,
    move,
    dropOn,
  };
}
