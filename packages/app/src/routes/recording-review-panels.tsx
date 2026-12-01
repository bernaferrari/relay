import { RecordingActionIcon } from "./recording-action-icon";
/** @jsxImportSource react */
import type {
  AuthoringFullPageCapture,
  AuthoringRawOptimizationProposalResponse,
} from "@relay/protocol";
import { ScrollArea } from "@relay/ui-react/components/scroll-area";
import { Checkbox } from "@relay/ui-react/components/checkbox";
import { Button } from "@relay/ui-react/components/button";
import { ScreenshotMomentSwitch } from "../components/screenshot-moment-switch";
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import {
  pickRecordingEvidenceControl,
  imagePointFromClick,
  type RecordingEvidenceControl,
} from "../data/recording-evidence-target";
import {
  ListChecks,
  MoreHorizontal,
  Redo2,
  Sparkles,
  ScanLine,
  Scissors,
  Undo2,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@relay/ui-react/components/dropdown-menu";
import { EmptyState } from "../components/product-patterns";
import {
  recordedMomentCount,
  reviewActionCopy,
  type ReviewAction,
} from "./recording-review-presentation";
import { ScreenshotPlaceholder } from "../components/screenshot-placeholder";

type OptimizationSuggestion = NonNullable<
  AuthoringRawOptimizationProposalResponse["proposal"]
>["suggestions"][number];

export function RecordingEvidencePanel({
  action,
  stepNumber,
  evidenceRole,
  previewUrl,
  onEvidenceRoleChange,
  onEvidenceSelect,
  fullPage,
  controls = [],
  exactMoment = true,
  loading = false,
  failureEvidence = false,
  showingReplayFailure = false,
  onShowReplayFailure,
}: {
  failureEvidence?: boolean;
  showingReplayFailure?: boolean;
  onShowReplayFailure?(): void;
  exactMoment?: boolean;
  loading?: boolean;
  controls?: readonly RecordingEvidenceControl[];
  action?: ReviewAction;
  stepNumber?: number;
  evidenceRole: "entrance" | "exit";
  previewUrl: string | null;
  onEvidenceRoleChange(role: "entrance" | "exit"): void;
  onEvidenceSelect?(evidenceId: string): void;
  fullPage?: AuthoringFullPageCapture;
}) {
  const [showElements, setShowElements] = useState(false);
  const [hovered, setHovered] = useState<RecordingEvidenceControl>();
  const hasScreens =
    Boolean(previewUrl) ||
    failureEvidence ||
    Boolean(action?.evidence?.some((item) => item.kind === "screenshot"));
  const [imageSize, setImageSize] = useState({ width: 1, height: 1 });
  // The tap happens on the screen as it was before the step, so only Before carries it.
  const tapPoint =
    evidenceRole === "entrance" && exactMoment && !showingReplayFailure
      ? action?.tapPoint
      : undefined;
  const stage = useRef<HTMLDivElement>(null);
  const [captureHeight, setCaptureHeight] = useState(0);
  useLayoutEffect(() => {
    const element = stage.current;
    if (!element) return;
    const measure = () => {
      const style = getComputedStyle(element);
      setCaptureHeight(
        Math.max(
          0,
          element.clientHeight -
            parseFloat(style.paddingTop || "0") -
            parseFloat(style.paddingBottom || "0"),
        ),
      );
    };
    measure();
    const observer =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(element);
    return () => observer?.disconnect();
  }, []);
  return (
    <section
      className={`@container grid h-full min-h-0 min-w-0 ${fullPage ? "grid-rows-[auto_auto_minmax(0,1fr)]" : "grid-rows-[auto_minmax(0,1fr)]"} self-start p-3 text-card-foreground`}
      aria-labelledby="recording-evidence-title"
    >
      {/* The selected row already names the step; the stage only says which moment it shows. */}
      <h2 id="recording-evidence-title" className="sr-only">
        {action
          ? `${stepNumber ? `Step ${stepNumber}: ` : ""}${reviewActionCopy(action).title}`
          : "Step preview"}
      </h2>
      <div className="relative flex min-h-8 items-center justify-center">
        {/* Before/After and Elements only mean something once there is a screen to show. */}
        {hasScreens ? (
          <>
            <ScreenshotMomentSwitch
              label="Evidence moment"
              value={showingReplayFailure ? "failure" : evidenceRole}
              items={[
                { value: "entrance", label: "Before" },
                { value: "exit", label: "After" },
                ...(failureEvidence ? [{ value: "failure" as const, label: "At failure" }] : []),
              ]}
              onChange={(moment: "entrance" | "exit" | "failure") =>
                moment === "failure" ? onShowReplayFailure?.() : onEvidenceRoleChange(moment)
              }
            />
            <Button
              className="absolute right-0"
              size="sm"
              variant="ghost"
              aria-label="Show tappable areas"
              aria-pressed={showElements}
              title="Outline everything Relay can tap on this screen"
              onClick={() => setShowElements(!showElements)}
            >
              <ScanLine aria-hidden="true" />
              <span className="@max-[520px]:sr-only">Tappable areas</span>
            </Button>
          </>
        ) : null}
      </div>
      {fullPage ? (
        <div className="mt-2 grid gap-2 rounded-md border border-border bg-muted/40 p-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <strong>Full page · {fullPage.status === "completed" ? "complete" : "partial"}</strong>
          </div>
          <p className="text-muted-foreground">{fullPage.message}</p>
          <div className="flex flex-wrap gap-1">
            {fullPage.frames.map((frame) => (
              <Button
                key={frame.evidenceId}
                size="sm"
                variant="outline"
                onClick={() => onEvidenceSelect?.(frame.evidenceId)}
              >
                Part {frame.index + 1}
              </Button>
            ))}
            {fullPage.diagnosticFrames.map((frame) => (
              <Button
                key={frame.evidenceId}
                size="sm"
                variant="ghost"
                disabled
                title="Rejected diagnostic frame"
              >
                Diagnostic part {frame.index + 1}
              </Button>
            ))}
          </div>
          {fullPage.status === "stopped" ? (
            <details className="text-muted-foreground">
              <summary>Why this is partial</summary>
              <p className="mt-1">{fullPage.message}</p>
            </details>
          ) : null}
        </div>
      ) : null}
      <div
        ref={stage}
        className="mt-3 flex min-h-0 items-start justify-center overflow-hidden p-2"
        style={{ "--capture-height": `${captureHeight}px` } as CSSProperties}
      >
        {loading ? (
          <div
            role="status"
            aria-label="Loading screenshot"
            className="pointer-events-none aspect-[9/19.5] h-full max-w-full rounded-2xl bg-muted/30 ring-1 ring-border/40"
          />
        ) : previewUrl ? (
          <div
            className="relative max-h-full max-w-full"
            onPointerLeave={() => setHovered(undefined)}
            onPointerMove={(event) => {
              const img = event.currentTarget.querySelector("img");
              if (!img) return;
              const point = imagePointFromClick(event, img);
              setHovered(point ? pickRecordingEvidenceControl(controls, point) : undefined);
            }}
          >
            <img
              className="block h-auto max-h-(--capture-height) w-auto max-w-full rounded-md object-contain"
              src={previewUrl}
              alt={
                showingReplayFailure
                  ? `Screen when step failed: ${action?.intent}`
                  : exactMoment
                    ? `${evidenceRole === "entrance" ? "Before" : "After"} the step: ${action?.intent}${tapPoint ? " (the circle marks the tap)" : ""}`
                    : `Screenshot for step: ${action?.intent}`
              }
              onLoad={(event) => {
                setImageSize({
                  width: event.currentTarget.naturalWidth,
                  height: event.currentTarget.naturalHeight,
                });
                setHovered(undefined);
              }}
            />
            {tapPoint ? (
              // Where the recorded tap landed, so the screenshot explains the step on its own.
              <span
                data-slot="recorded-tap"
                aria-hidden="true"
                className="pointer-events-none absolute left-(--tap-x) top-(--tap-y) flex size-9 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-brand bg-brand/25 shadow-md ring-2 ring-white/90"
                style={
                  {
                    "--tap-x": `${tapPoint.xRatio * 100}%`,
                    "--tap-y": `${tapPoint.yRatio * 100}%`,
                  } as CSSProperties
                }
              >
                <span className="size-2 rounded-full bg-brand" />
              </span>
            ) : null}
            {(showElements ? controls : hovered ? [hovered] : []).map((control) => (
              <div
                key={control.id}
                className="pointer-events-none absolute left-(--box-left) top-(--box-top) h-(--box-height) w-(--box-width) rounded-sm border border-info bg-info/5"
                style={
                  {
                    "--box-left": `${(control.rect.x / imageSize.width) * 100}%`,
                    "--box-top": `${(control.rect.y / imageSize.height) * 100}%`,
                    "--box-width": `${(control.rect.width / imageSize.width) * 100}%`,
                    "--box-height": `${(control.rect.height / imageSize.height) * 100}%`,
                  } as CSSProperties
                }
              >
                {hovered?.id === control.id ? (
                  <span className="absolute bottom-full start-0 mb-1 flex max-w-64 items-center gap-2 rounded-md border border-border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-sm">
                    <span className="truncate">{control.name}</span>
                    <code className="text-xs text-muted-foreground">{control.role}</code>
                  </span>
                ) : null}
              </div>
            ))}
            {showElements && !controls.length ? (
              <span className="absolute inset-x-2 bottom-2 rounded-md bg-popover p-2 text-center text-xs text-muted-foreground">
                Relay didn’t record any tappable areas with this screenshot.
              </span>
            ) : null}
          </div>
        ) : (
          <div className="self-center">
            <ScreenshotPlaceholder
              title={action ? "No screenshot for this step" : "Select a step"}
              detail={
                action
                  ? hasScreens
                    ? "Switch between Before and After, or choose another step."
                    : "Relay didn’t save a screen for this step. Choose another step to see its screen."
                  : "Its before and after frames will appear here."
              }
            />
          </div>
        )}
      </div>
    </section>
  );
}

export function RecordingActionsPanel({
  actions,
  selectedActionIds,
  inlineEditor,
  titleEditor,
  rowTools,
  optimization,
  canOptimize,
  editing,
  selecting = false,
  onSelectionModeChange,
  onOptimize,
  trim,
  history,
  onSelect,
  onToggle,
  failedActionId,
}: {
  actions: readonly ReviewAction[];
  failedActionId?: string;
  selectedActionIds: readonly string[];
  /** Shown inside the list, right under the (last) selected step. */
  inlineEditor?: ReactNode;
  /** Replaces the selected step's title so it can be renamed where it is read. */
  titleEditor?: ReactNode;
  /** The selected step's own menu, drawn at the end of its row. */
  rowTools?: ReactNode;
  optimization: {
    isFetching: boolean;
    isFetched: boolean;
    suggestions: readonly OptimizationSuggestion[];
  };
  canOptimize: boolean;
  editing: boolean;
  selecting?: boolean;
  onSelectionModeChange?(active: boolean): void;
  onOptimize(): void;
  /** The recording trimmer, toggled from the same toolbar as the other step tools. */
  trim?: { open: boolean; onToggle(): void };
  /** Undo and redo for step edits; shown while editing. */
  history?: { canUndo: boolean; canRedo: boolean; onUndo(): void; onRedo(): void };
  onSelect(actionId: string): void;
  onToggle(actionId: string, checked: boolean): void;
}) {
  let actionOrdinal = 0;
  return (
    <section
      className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden text-card-foreground"
      aria-labelledby="recording-actions-title"
    >
      <div className="flex min-h-12 min-w-0 items-center justify-between gap-2 border-b border-border px-4 py-2">
        <h2
          id="recording-actions-title"
          className="flex items-center gap-2 text-sm font-medium"
          aria-label={recordedMomentCount(actions.length)}
        >
          Steps
          <span className="rounded-md bg-muted px-1.5 py-0.5 text-xs font-normal text-muted-foreground">
            {actions.length}
          </span>
        </h2>
        {/* Every way to change the steps lives here, beside the steps; the page header keeps
            only naming and saving. */}
        <div className="-mr-2 flex min-w-0 items-center justify-end gap-0.5">
          {editing && history ? (
            <div className="flex items-center" role="group" aria-label="Edit history">
              {(
                [
                  ["Undo", Undo2, history.onUndo, history.canUndo],
                  ["Redo", Redo2, history.onRedo, history.canRedo],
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
          {editing && !selecting ? (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={<Button size="icon-sm" variant="ghost" aria-label="More step tools" />}
              >
                <MoreHorizontal aria-hidden="true" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-56">
                <DropdownMenuItem onClick={() => onSelectionModeChange?.(true)}>
                  <ListChecks aria-hidden="true" />
                  Select several steps
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={onOptimize}
                  disabled={!canOptimize || optimization.isFetching}
                >
                  <Sparkles aria-hidden="true" />
                  {optimization.isFetching ? "Checking…" : "Suggest improvements"}
                </DropdownMenuItem>
                {trim ? (
                  <DropdownMenuItem onClick={trim.onToggle}>
                    <Scissors aria-hidden="true" />
                    {trim.open ? "Hide trim" : "Trim recording"}
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
          {selecting ? (
            <Button size="sm" variant="ghost" onClick={() => onSelectionModeChange?.(false)}>
              Done selecting
            </Button>
          ) : null}
        </div>
      </div>

      {editing && optimization.suggestions.length ? (
        <div
          className="grid gap-1.5 border-b border-border bg-muted p-3"
          aria-label="Cleanup suggestions"
        >
          <div className="grid gap-0.5">
            <strong className="text-xs">
              {optimization.suggestions.length} suggested improvements
            </strong>
            <span className="text-xs text-muted-foreground">
              Select a suggestion to inspect its step.
            </span>
          </div>
          {optimization.suggestions.map((suggestion) => (
            <button
              type="button"
              key={suggestion.rawEventId}
              onClick={() => onSelect(suggestion.actionId)}
            >
              <Sparkles aria-hidden="true" />
              <span>{suggestion.reason}</span>
            </button>
          ))}
        </div>
      ) : editing && optimization.isFetched ? (
        <p className="border-b border-border p-3 text-xs text-muted-foreground" role="status">
          No improvements suggested for these steps.
        </p>
      ) : null}

      {actions.length ? (
        <ScrollArea className="min-h-0 flex-1">
          {/* Same row as the saved Test's step list: muted number, gesture, title. */}
          <ol className="grid list-none divide-y divide-border p-0" aria-label="Recorded actions">
            {actions.map((step) => {
              const copy = reviewActionCopy(step);
              const ordinal = copy.kind === "pause" ? actionOrdinal : ++actionOrdinal;
              const selected = selectedActionIds.includes(step.id);
              const editsHere = Boolean(inlineEditor) && step.id === selectedActionIds.at(-1);
              return (
                <li key={step.id} data-selected={selected} className="grid">
                  <div
                    data-selected={selected}
                    className="relative flex min-h-12 items-stretch transition-colors hover:bg-muted/40 data-[selected=true]:bg-muted/60"
                  >
                    {selected && !selecting ? (
                      <span
                        aria-hidden="true"
                        className="absolute inset-y-2 left-0 w-0.5 rounded-full bg-brand"
                      />
                    ) : null}
                    {selecting ? (
                      <span className="flex items-center pl-3">
                        <Checkbox
                          checked={selected}
                          onCheckedChange={(checked) => onToggle(step.id, checked)}
                          aria-label={`Select ${copy.title}`}
                        />
                      </span>
                    ) : null}
                    <StepRowTitle
                      step={step}
                      title={copy.title}
                      marker={copy.kind === "pause" ? undefined : ordinal}
                      selected={selected}
                      failed={step.id === failedActionId}
                      editor={editsHere && !selecting ? titleEditor : undefined}
                      onSelect={() => onSelect(step.id)}
                    />
                    {editsHere && rowTools && !selecting ? (
                      <span className="flex shrink-0 items-center pr-2">{rowTools}</span>
                    ) : null}
                  </div>
                  {editsHere ? (
                    <div
                      data-slot="inline-step-editor"
                      className="bg-muted/60 pr-3 pb-2.5 pl-17 empty:hidden"
                    >
                      {inlineEditor}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ol>
        </ScrollArea>
      ) : (
        <EmptyState
          title="No steps yet"
          detail="Start a new recording and interact with the app to add steps."
        />
      )}
    </section>
  );
}

/** Number, gesture and name for one step; the step being edited shows its name as a field. */
function StepRowTitle({
  step,
  title,
  marker,
  selected,
  failed,
  editor,
  onSelect,
}: {
  step: ReviewAction;
  title: string;
  /** The step's number; pauses have none. */
  marker?: number;
  selected: boolean;
  failed: boolean;
  editor?: ReactNode;
  onSelect(): void;
}) {
  const grid =
    "grid min-w-0 flex-1 grid-cols-[20px_16px_minmax(0,1fr)] items-center gap-2.5 px-3 py-2.5 text-left";
  const lead = (
    <>
      <span className="flex justify-center text-xs tabular-nums text-muted-foreground">
        {marker ?? <MoreHorizontal className="size-3.5" aria-hidden="true" />}
      </span>
      <span className="flex justify-center text-muted-foreground [&_svg]:size-4">
        <RecordingActionIcon action={step} />
      </span>
    </>
  );
  const status = failed ? (
    <small className="mt-0.5 block text-xs text-destructive">Failed</small>
  ) : step.proofStatus === "unresolved" ? (
    <small className="mt-0.5 block text-xs text-warning-foreground">Needs setup</small>
  ) : null;
  if (editor)
    return (
      <div className={grid}>
        {lead}
        <span className="min-w-0">
          {editor}
          {status}
        </span>
      </div>
    );
  return (
    <button
      type="button"
      aria-pressed={selected}
      className={`${grid} focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring`}
      onClick={onSelect}
    >
      {lead}
      <span className="min-w-0">
        <strong className="block text-sm font-medium break-words">{title}</strong>
        {status}
      </span>
    </button>
  );
}
