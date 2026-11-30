/** @jsxImportSource react */
import { Tooltip, TooltipContent, TooltipTrigger } from "@relay/ui-react/components/tooltip";
import { Button } from "@relay/ui-react/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@relay/ui-react/components/dropdown-menu";
import { MoreHorizontal, Play, Redo2, RotateCcw, Save, Undo2 } from "lucide-react";

export function RecordingReviewActions(props: {
  editing: boolean;
  pending: boolean;
  canEdit: boolean;
  canUndo: boolean;
  canRedo: boolean;
  canSave: boolean;
  canReplay: boolean;
  autoSave: boolean;
  runsBeforeSave: boolean;
  saveDisabled: boolean;
  intoTestName?: string;
  saving?: "checking" | "saving";
  replaying: boolean;
  deviceName: string;
  onUndo(): void;
  onRedo(): void;
  onEdit(): void;
  onReplay(): void;
  onSave(): void;
  onSaveDraft?(): void;
}) {
  const saveLabel = props.intoTestName
    ? `${props.runsBeforeSave ? "Run and add to" : "Add to"} “${props.intoTestName}”`
    : props.runsBeforeSave
      ? "Run and save"
      : "Save test";
  return (
    <>
      {props.editing ? (
        // Icons with names on hover: history is secondary to Done editing and Run test.
        <div className="flex items-center" role="group" aria-label="Edit history">
          {(
            [
              ["Undo", Undo2, props.onUndo, props.canUndo],
              ["Redo", Redo2, props.onRedo, props.canRedo],
            ] as const
          ).map(([label, Icon, onClick, can]) => (
            <Tooltip key={label}>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={label}
                    onClick={onClick}
                    disabled={!props.canEdit || !can}
                  />
                }
              >
                <Icon aria-hidden="true" />
              </TooltipTrigger>
              <TooltipContent
                sideOffset={6}
                className="rounded-md border border-border bg-card px-2 py-1 text-xs shadow-md"
              >
                {label}
              </TooltipContent>
            </Tooltip>
          ))}
        </div>
      ) : null}
      <Button
        variant="ghost"
        aria-pressed={props.editing}
        onClick={props.onEdit}
        disabled={props.pending}
      >
        {props.editing ? "Done editing" : "Edit steps"}
      </Button>
      {props.canReplay && !props.autoSave ? (
        <Button
          variant={props.canSave ? "ghost" : "default"}
          title={`Replay on ${props.deviceName}`}
          onClick={props.onReplay}
          disabled={props.pending}
        >
          <Play aria-hidden="true" />
          {props.replaying ? "Replaying…" : "Run test"}
        </Button>
      ) : null}
      {props.canSave ? (
        <Button
          variant="default"
          onClick={props.onSave}
          disabled={props.pending || props.saveDisabled}
          aria-busy={Boolean(props.saving)}
          title={
            props.runsBeforeSave
              ? `Run edited steps on ${props.deviceName} before saving`
              : undefined
          }
        >
          <Save aria-hidden="true" />
          {props.saving === "checking"
            ? "Running…"
            : props.saving === "saving"
              ? "Saving…"
              : saveLabel}
        </Button>
      ) : null}
      {props.canReplay && props.autoSave ? (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="ghost"
                size="icon"
                aria-label="More review actions"
                disabled={props.pending}
              />
            }
          >
            <MoreHorizontal aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={props.onReplay}>
              <RotateCcw aria-hidden="true" />
              Run without saving
            </DropdownMenuItem>
            {props.onSaveDraft ? (
              <DropdownMenuItem onClick={props.onSaveDraft}>Save draft and close</DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </>
  );
}
