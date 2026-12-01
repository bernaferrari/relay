/** @jsxImportSource react */
import type { AuthoringRecordingEdit, StepTarget } from "@relay/protocol";
import { Button } from "@relay/ui-react/components/button";
import { Input } from "@relay/ui-react/components/input";
import { Combine, Trash2 } from "lucide-react";
import { useState } from "react";

import type {
  ProductRecordingState,
  RecordingProductService,
} from "../data/recording-product-service";
import type { RecordingEvidenceControl } from "../data/recording-evidence-target";
import { tryReviewTarget } from "../data/recording-try-target";
import { RecordingTargetPicker } from "./recording-target-picker";
import { RecordingWaitConditions } from "./recording-wait-conditions";
import { RemoveStepsDialog, type StepTargetPicking } from "./recording-step-menu";
import type { ReviewAction } from "./recording-review-presentation";

/** How "Tap something else" finds, tries, and keeps a new target for one step. */
export function stepTargetPicking({
  state,
  productService,
  controls,
  previewUrl,
  onKeep,
}: {
  state?: ProductRecordingState;
  productService: RecordingProductService;
  controls: readonly RecordingEvidenceControl[];
  previewUrl?: string | null;
  onKeep(target: StepTarget): void;
}): StepTargetPicking {
  return {
    controls,
    previewUrl: previewUrl ?? null,
    onKeep,
    onTry: (control) =>
      tryReviewTarget({
        previewTarget: productService.previewTarget,
        selectedTarget: state?.selectedTarget,
        control,
        confirmStartingState: async () =>
          state?.selectedTarget
            ? { ok: true }
            : { ok: false, detail: "Restore the recording Device before trying this target." },
        observe: async () => {
          if (!productService.observeTarget || !state?.selectedTarget) return [];
          return productService.observeTarget(state.selectedTarget);
        },
      }),
  };
}

/**
 * The selected step's name, edited where it is shown. Enter or leaving the field keeps the
 * change, Escape puts the saved name back, and ⌥↑/⌥↓ move the step.
 */
export function RecordingStepTitleField({
  action,
  value,
  onChange,
  canEdit,
  onEdit,
  onMove,
}: {
  action: Pick<ReviewAction, "id" | "intent">;
  value: string;
  onChange(value: string): void;
  canEdit: boolean;
  onEdit(edit: AuthoringRecordingEdit): void;
  onMove(offset: -1 | 1): void;
}) {
  function commit() {
    const intent = value.trim();
    if (!intent) return onChange(action.intent);
    if (canEdit && intent !== action.intent)
      onEdit({ kind: "rename", actionId: action.id, intent });
  }
  return (
    <Input
      id="review-action-intent"
      aria-label="What this step does"
      title="Rename this step"
      value={value}
      maxLength={240}
      disabled={!canEdit}
      onChange={(event) => onChange(event.currentTarget.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          event.currentTarget.blur();
        } else if (event.key === "Escape") {
          event.preventDefault();
          onChange(action.intent);
        } else if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
          event.preventDefault();
          onMove(event.key === "ArrowUp" ? -1 : 1);
        }
      }}
      // Reads as the step's title until you point at it; then it shows it can be typed in.
      className="-my-1 -ml-2 h-8 border-transparent bg-transparent px-2 font-medium shadow-none hover:border-input disabled:bg-transparent dark:bg-transparent"
    />
  );
}

/**
 * What opens under the selected row: only what needs attention. Existing waits, a way to fix a
 * tap that failed, or the actions for several selected steps. Usually nothing.
 */
export function RecordingReviewInspector({
  selectedActions,
  selectedAction,
  canEdit,
  selectionIsContiguous,
  failed,
  onEdit,
  onSaveWait,
  target,
}: {
  selectedActions: readonly ReviewAction[];
  selectedAction?: ReviewAction;
  canEdit: boolean;
  selectionIsContiguous: boolean;
  /** The selected step is where the last run stopped. */
  failed: boolean;
  onEdit(edit: AuthoringRecordingEdit): void;
  onSaveWait?(edit: AuthoringRecordingEdit): Promise<void>;
  target: StepTargetPicking;
}) {
  const [removeOpen, setRemoveOpen] = useState(false);
  if (selectedAction) {
    const fixTarget =
      selectedAction.kind === "tap" && (failed || selectedAction.proofStatus === "unresolved");
    if (!fixTarget && !selectedAction.waitConditions?.length) return null;
    return (
      <div className="grid gap-3 pt-1" aria-label="Step details" role="group">
        <RecordingWaitConditions
          key={selectedAction.id}
          action={selectedAction}
          canEdit={canEdit}
          onEdit={onEdit}
          onSaveWait={onSaveWait}
        />
        {fixTarget ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground">
              {failed
                ? "This tap didn’t work when the test ran."
                : "Relay isn’t sure what this taps."}
            </p>
            <RecordingTargetPicker {...target} canEdit={canEdit} />
          </div>
        ) : null}
      </div>
    );
  }
  if (selectedActions.length < 2) return null;
  return (
    <div className="flex items-center gap-2 pt-1">
      <span className="text-xs text-muted-foreground">{selectedActions.length} steps selected</span>
      <div className="ml-auto flex items-center gap-1">
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            onEdit({ kind: "merge", actionIds: selectedActions.map((action) => action.id) })
          }
          disabled={!canEdit || !selectionIsContiguous}
          title={
            selectionIsContiguous
              ? "Combine into one step"
              : "Only steps next to each other can be combined"
          }
        >
          <Combine aria-hidden="true" /> Merge
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={!canEdit}
          onClick={() => setRemoveOpen(true)}
          className="text-destructive hover:text-destructive"
        >
          <Trash2 aria-hidden="true" /> Remove
        </Button>
      </div>
      <RemoveStepsDialog
        open={removeOpen}
        onOpenChange={setRemoveOpen}
        title={`Remove ${selectedActions.length} steps?`}
        onRemove={() =>
          onEdit({ kind: "remove", actionIds: selectedActions.map((action) => action.id) })
        }
      />
    </div>
  );
}
