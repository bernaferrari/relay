/** @jsxImportSource react */
import type { AuthoringRecordingEdit, StepTarget } from "@relay/protocol";
import { Button } from "@relay/ui-react/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@relay/ui-react/components/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@relay/ui-react/components/dropdown-menu";
import { ArrowDown, ArrowUp, MoreHorizontal, Scissors, Target, Timer, Trash2 } from "lucide-react";
import { useState } from "react";
import type { RecordingEvidenceControl } from "../data/recording-evidence-target";
import type { ReviewTargetTryResult } from "../data/recording-try-target";
import { RecordingTargetPicker } from "./recording-target-picker";
import { RecordingWaitPicker } from "./recording-wait-picker";
import type { ReviewAction } from "./recording-review-presentation";

export type StepTargetPicking = {
  controls: readonly RecordingEvidenceControl[];
  previewUrl: string | null;
  onTry(control: RecordingEvidenceControl): Promise<ReviewTargetTryResult>;
  onKeep(target: StepTarget): void;
};

/** Everything you can do to one step beyond renaming it, behind the step's own ⋯ button. */
export function RecordingStepMenu({
  action,
  title,
  index,
  actionCount,
  canEdit,
  onEdit,
  onMove,
  target,
}: {
  action: ReviewAction;
  /** The step's name as the list shows it, for the remove confirmation. */
  title: string;
  index: number;
  actionCount: number;
  canEdit: boolean;
  onEdit(edit: AuthoringRecordingEdit): void;
  onMove(offset: -1 | 1): void;
  target: StepTargetPicking;
}) {
  const [dialog, setDialog] = useState<"target" | "wait" | "remove">();
  const close = (open: boolean) => {
    if (!open) setDialog(undefined);
  };
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Step options"
              title="Step options"
              disabled={!canEdit}
            />
          }
        >
          <MoreHorizontal aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-56">
          {action.kind === "tap" ? (
            <DropdownMenuItem onClick={() => setDialog("target")}>
              <Target aria-hidden="true" />
              Tap something else…
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem onClick={() => setDialog("wait")}>
            <Timer aria-hidden="true" />
            Wait for something first…
          </DropdownMenuItem>
          {action.stepCount === 2 ? (
            // Two actions can only split one way, so there is nothing to choose.
            <DropdownMenuItem
              onClick={() => onEdit({ kind: "split", actionId: action.id, atStep: 1 })}
            >
              <Scissors aria-hidden="true" />
              Split in two
            </DropdownMenuItem>
          ) : action.stepCount > 2 ? (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <Scissors aria-hidden="true" />
                Split in two
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                {Array.from({ length: action.stepCount - 1 }, (_, slot) => (
                  <DropdownMenuItem
                    key={slot}
                    onClick={() => onEdit({ kind: "split", actionId: action.id, atStep: slot + 1 })}
                  >
                    After action {slot + 1} of {action.stepCount}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={index <= 0} onClick={() => onMove(-1)}>
            <ArrowUp aria-hidden="true" />
            Move up
            <DropdownMenuShortcut>⌥↑</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuItem disabled={index >= actionCount - 1} onClick={() => onMove(1)}>
            <ArrowDown aria-hidden="true" />
            Move down
            <DropdownMenuShortcut>⌥↓</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={() => setDialog("remove")}>
            <Trash2 aria-hidden="true" />
            Remove step
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {action.kind === "tap" ? (
        <RecordingTargetPicker
          {...target}
          canEdit={canEdit}
          showTrigger={false}
          open={dialog === "target"}
          onOpenChange={close}
        />
      ) : null}
      <RecordingWaitPicker
        canEdit={canEdit}
        showTrigger={false}
        open={dialog === "wait"}
        onOpenChange={close}
        onInsert={(interaction) =>
          onEdit({ kind: "insert-before", actionId: action.id, interaction })
        }
      />
      <RemoveStepsDialog
        open={dialog === "remove"}
        onOpenChange={close}
        title={`Remove “${title}”?`}
        onRemove={() => onEdit({ kind: "remove", actionIds: [action.id] })}
      />
    </>
  );
}

/** One confirmation for removing steps; undo in the Steps header brings them back. */
export function RemoveStepsDialog({
  open,
  onOpenChange,
  title,
  onRemove,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  title: string;
  onRemove(): void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false} className="sm:max-w-sm">
        <DialogTitle className="break-words">{title}</DialogTitle>
        <DialogDescription>
          The test will need to run once more before you save it. Undo brings it back.
        </DialogDescription>
        <div className="flex flex-wrap items-center justify-end gap-2.5">
          <DialogClose render={<Button variant="ghost">Cancel</Button>} />
          <Button
            variant="destructive"
            onClick={() => {
              onOpenChange(false);
              onRemove();
            }}
          >
            Remove
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
