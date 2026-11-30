/** @jsxImportSource react */
import type { AuthoringRecordingEdit } from "@relay/protocol";
import { Button } from "@relay/ui-react/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@relay/ui-react/components/dialog";
import { ArrowDown, ArrowUp, Trash2 } from "lucide-react";
import { useState } from "react";

/** Move and remove for the selected step(s): small icons that sit on the step's own row. */
export function RecordingStepTools({
  actionCount,
  selectedActions,
  selectedIndex,
  canEdit,
  onEdit,
  onMoveSelected,
}: {
  actionCount: number;
  selectedActions: readonly { id: string }[];
  selectedIndex: number;
  canEdit: boolean;
  onEdit(edit: AuthoringRecordingEdit): void;
  onMoveSelected(offset: -1 | 1): void;
}) {
  const [deleteOpen, setDeleteOpen] = useState(false);
  if (!selectedActions.length) return null;
  const noun = selectedActions.length === 1 ? "step" : "steps";
  return (
    <div className="flex items-center gap-0.5">
      {selectedActions.length === 1 ? (
        <div className="flex items-center gap-0.5" role="group" aria-label="Reorder step">
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Move up"
            title="Move up"
            onClick={() => onMoveSelected(-1)}
            disabled={!canEdit || selectedIndex <= 0}
          >
            <ArrowUp aria-hidden="true" />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Move down"
            title="Move down"
            onClick={() => onMoveSelected(1)}
            disabled={!canEdit || selectedIndex === actionCount - 1}
          >
            <ArrowDown aria-hidden="true" />
          </Button>
        </div>
      ) : null}
      <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <DialogTrigger
          render={
            <Button
              size="icon-sm"
              variant="ghost"
              disabled={!canEdit}
              aria-label={`Remove ${noun}`}
              title={`Remove ${noun}`}
            />
          }
        >
          <Trash2 aria-hidden="true" />
        </DialogTrigger>
        <DialogContent showCloseButton={false}>
          <DialogTitle>Remove selected {noun}?</DialogTitle>
          <DialogDescription>
            This changes the steps and requires a new replay before saving.
          </DialogDescription>
          <div className="flex flex-wrap items-center justify-end gap-2.5">
            <DialogClose render={<Button variant="ghost">Cancel</Button>} />
            <Button
              variant="destructive"
              onClick={() => {
                setDeleteOpen(false);
                onEdit({ kind: "remove", actionIds: selectedActions.map((action) => action.id) });
              }}
            >
              Remove
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
