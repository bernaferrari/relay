/** @jsxImportSource react */
import { Button } from "@relay/ui-react/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@relay/ui-react/components/dropdown-menu";
import {
  ListChecks,
  MoreHorizontal,
  Play,
  Redo2,
  RotateCcw,
  Save,
  Scissors,
  Sparkles,
  Undo2,
} from "lucide-react";

/** Tools that change the steps as a whole; they share the header's one menu. */
export type RecordingStepListTools = {
  onSelectSeveral(): void;
  onSuggest(): void;
  canSuggest: boolean;
  suggesting: boolean;
  trim?: { open: boolean; onToggle(): void };
};

/** The page header's actions: undo/redo, run, save, and one menu for everything else. */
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
  history?: { canUndo: boolean; canRedo: boolean; onUndo(): void; onRedo(): void };
  stepTools?: RecordingStepListTools;
}) {
  const saveLabel = props.intoTestName
    ? `${props.runsBeforeSave ? "Run and add to" : "Add to"} “${props.intoTestName}”`
    : props.runsBeforeSave
      ? "Run and save"
      : "Save test";
  const runWithoutSaving = props.canReplay && props.autoSave;
  const tools = props.stepTools;
  const hasMenu = Boolean(tools || runWithoutSaving || props.onSaveDraft);
  return (
    <>
      {props.history ? (
        <div className="flex items-center" role="group" aria-label="Edit history">
          {(
            [
              ["Undo", Undo2, props.history.onUndo, props.history.canUndo],
              ["Redo", Redo2, props.history.onRedo, props.history.canRedo],
            ] as const
          ).map(([label, Icon, onClick, can]) => (
            <Button
              key={label}
              size="icon-sm"
              variant="ghost"
              aria-label={label}
              title={label}
              onClick={onClick}
              disabled={!can}
            >
              <Icon aria-hidden="true" />
            </Button>
          ))}
        </div>
      ) : null}
      {hasMenu ? (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="More review actions"
                title="More"
              />
            }
          >
            <MoreHorizontal aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-56">
            {tools ? (
              <>
                <DropdownMenuItem onClick={tools.onSelectSeveral} disabled={props.pending}>
                  <ListChecks aria-hidden="true" />
                  Select several steps
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={tools.onSuggest}
                  disabled={!tools.canSuggest || tools.suggesting}
                >
                  <Sparkles aria-hidden="true" />
                  {tools.suggesting ? "Checking…" : "Suggest improvements"}
                </DropdownMenuItem>
                {tools.trim ? (
                  <DropdownMenuItem onClick={tools.trim.onToggle}>
                    <Scissors aria-hidden="true" />
                    {tools.trim.open ? "Hide trim" : "Trim recording"}
                  </DropdownMenuItem>
                ) : null}
              </>
            ) : null}
            {tools && (runWithoutSaving || props.onSaveDraft) ? <DropdownMenuSeparator /> : null}
            {runWithoutSaving ? (
              <DropdownMenuItem onClick={props.onReplay} disabled={props.pending}>
                <RotateCcw aria-hidden="true" />
                Run without saving
              </DropdownMenuItem>
            ) : null}
            {props.onSaveDraft ? (
              <DropdownMenuItem onClick={props.onSaveDraft} disabled={props.pending}>
                Save draft and close
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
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
    </>
  );
}
