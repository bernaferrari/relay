/** @jsxImportSource react */
import type { AuthoringRecordingEdit } from "@relay/protocol";
import { Button } from "@relay/ui-react/components/button";
import { Field, FieldLabel } from "@relay/ui-react/components/field";
import { Input } from "@relay/ui-react/components/input";
import { Combine, Scissors } from "lucide-react";

import type {
  ProductRecordingState,
  RecordingProductService,
} from "../data/recording-product-service";
import type { RecordingEvidenceControl } from "../data/recording-evidence-target";
import { tryReviewTarget } from "../data/recording-try-target";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@relay/ui-react/components/dropdown-menu";
import { RecordingTargetPicker } from "./recording-target-picker";
import { RecordingWaitPicker } from "./recording-wait-picker";
import { RecordingWaitConditions } from "./recording-wait-conditions";
import { RecordingStepTools } from "./recording-step-tools";

type ReviewAction = NonNullable<
  NonNullable<ProductRecordingState["snapshot"]>["review"]
>["actions"][number];

export function RecordingReviewInspector({
  actions,
  selectedActions,
  selectedAction,
  selectedIndex,
  actionIntent,
  setActionIntent,
  canEdit,
  selectionIsContiguous,
  onEdit,
  onSaveWait,
  onMoveSelected,
  state,
  productService,
  controls,
  previewUrl,
}: {
  actions: readonly ReviewAction[];
  selectedActions: readonly ReviewAction[];
  selectedAction?: ReviewAction;
  selectedIndex: number;
  actionIntent: string;
  setActionIntent: (value: string) => void;
  canEdit: boolean;
  selectionIsContiguous: boolean;
  onEdit: (edit: AuthoringRecordingEdit) => void;
  onSaveWait?: (edit: AuthoringRecordingEdit) => Promise<void>;
  onMoveSelected: (offset: -1 | 1) => void;
  state?: ProductRecordingState;
  productService: RecordingProductService;
  controls: readonly RecordingEvidenceControl[];
  previewUrl?: string | null;
}) {
  return (
    <aside className="flex min-w-0 flex-col text-card-foreground" aria-label="Step editor">
      <section className="grid gap-2" aria-labelledby="review-editor-title">
        {/* The row above already names the step being edited; this label is for screen readers. */}
        <h2 id="review-editor-title" className="sr-only">
          {selectedActions.length === 0
            ? "Select a step"
            : selectedActions.length === 1
              ? "Edit step"
              : `${selectedActions.length} steps selected`}
        </h2>
        {selectedAction ? (
          <>
            <Field>
              {/* The step's row above already names it; the field's label is for screen readers. */}
              <FieldLabel htmlFor="review-action-intent" className="sr-only">
                What this step does
              </FieldLabel>
              {/* Save appears only once the instruction differs from what's saved. */}
              <div className="flex gap-2">
                <Input
                  id="review-action-intent"
                  value={actionIntent}
                  onChange={(event) => setActionIntent(event.currentTarget.value)}
                  maxLength={240}
                  disabled={!canEdit}
                />
                {canEdit && actionIntent.trim() && actionIntent.trim() !== selectedAction.intent ? (
                  <Button
                    size="sm"
                    aria-label="Save instruction"
                    className="h-auto"
                    onClick={() =>
                      onEdit({
                        kind: "rename",
                        actionId: selectedAction.id,
                        intent: actionIntent.trim(),
                      })
                    }
                  >
                    Save
                  </Button>
                ) : null}
              </div>
            </Field>
            <RecordingWaitConditions
              key={selectedAction.id}
              action={selectedAction}
              canEdit={canEdit}
              onEdit={onEdit}
              onSaveWait={onSaveWait}
            />
            <div
              className="-ml-2 flex flex-wrap items-center gap-1"
              role="group"
              aria-label="Change this step"
            >
              {selectedAction.kind === "tap" ? (
                <RecordingTargetPicker
                  controls={controls}
                  canEdit={canEdit}
                  previewUrl={previewUrl ?? null}
                  onTry={(control) =>
                    tryReviewTarget({
                      previewTarget: productService.previewTarget,
                      selectedTarget: state?.selectedTarget,
                      control,
                      confirmStartingState: async () =>
                        state?.selectedTarget
                          ? { ok: true }
                          : {
                              ok: false,
                              detail: "Restore the recording Device before trying this target.",
                            },
                      observe: async () => {
                        if (!productService.observeTarget || !state?.selectedTarget) return [];
                        return productService.observeTarget(state.selectedTarget);
                      },
                    })
                  }
                  onKeep={(target) =>
                    onEdit({
                      kind: "replace",
                      actionId: selectedAction.id,
                      interaction: { kind: "tap", target },
                    })
                  }
                />
              ) : null}
              <RecordingWaitPicker
                canEdit={canEdit}
                onInsert={(interaction) =>
                  onEdit({ kind: "insert-before", actionId: selectedAction.id, interaction })
                }
              />
              {selectedAction.stepCount > 1 ? (
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={!canEdit}
                        title="This step holds several recorded actions; split it in two"
                      />
                    }
                  >
                    <Scissors aria-hidden="true" />
                    Split
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start">
                    {Array.from({ length: selectedAction.stepCount - 1 }, (_, index) => (
                      <DropdownMenuItem
                        key={index}
                        onClick={() =>
                          onEdit({ kind: "split", actionId: selectedAction.id, atStep: index + 1 })
                        }
                      >
                        After action {index + 1} of {selectedAction.stepCount}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : null}
            </div>
          </>
        ) : selectedActions.length > 1 ? (
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">
              {selectedActions.length} steps selected
            </span>
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                onEdit({ kind: "merge", actionIds: selectedActions.map((action) => action.id) })
              }
              disabled={!canEdit || !selectionIsContiguous}
              title={selectionIsContiguous ? undefined : "Only steps next to each other can merge"}
            >
              <Combine aria-hidden="true" /> Merge
            </Button>
            <div className="ml-auto -mr-2">
              <RecordingStepTools
                actionCount={actions.length}
                selectedActions={selectedActions}
                selectedIndex={selectedIndex}
                canEdit={canEdit}
                onEdit={onEdit}
                onMoveSelected={onMoveSelected}
              />
            </div>
          </div>
        ) : (
          <p className="text-xs leading-normal text-muted-foreground">
            Choose a step to rename, reorder, replace, split, or remove it.
          </p>
        )}
      </section>
    </aside>
  );
}
