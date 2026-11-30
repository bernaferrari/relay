/** @jsxImportSource react */
import { Button } from "@relay/ui-react/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@relay/ui-react/components/dropdown-menu";
import { MoreHorizontal, Play, RotateCcw, Save } from "lucide-react";

export function RecordingReviewActions(props: {
  pending: boolean;
  canSave: boolean;
  canReplay: boolean;
  autoSave: boolean;
  runsBeforeSave: boolean;
  saveDisabled: boolean;
  intoTestName?: string;
  saving?: "checking" | "saving";
  replaying: boolean;
  deviceName: string;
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
