import {
  TestWorkspace,
  TestWorkspaceHeader,
  WorkspaceScreenshot,
} from "../components/test-workspace";
/** @jsxImportSource react */
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@relay/ui-react/components/button";
import {
  AppWindow,
  Camera,
  Check,
  ChevronRight,
  Circle,
  CircleCheck,
  CircleAlert,
  CircleX,
  CircleDot,
  Clock,
  Hand,
  Eye,
  Flag,
  Keyboard,
  ListChecks,
  LoaderCircle,
  MoveUpRight,
} from "lucide-react";
import {
  decidedByReference,
  type CaptureReviewAction,
  type CaptureReviewItem,
} from "@relay/protocol";
import {
  formatDuration,
  type StoryAction,
  type StoryActionKind,
  type StoryState,
  type StoryStep,
} from "../data/run-story";
import { EvidenceImageViewer } from "../components/evidence-image-viewer";
import { ReferenceCompareLine } from "./reference-compare-dialog";
import { StatusPill, type RunState } from "../components/run-status";
import {
  ReportVideoInspector,
  type ReportVideoInterval,
} from "../components/report-video-inspector";
import type { ReportVideoMedia } from "../data/run-report-model";
import { ScreenshotPlaceholder } from "../components/screenshot-placeholder";

export type RunStoryStatus = "running" | "passed" | "review" | "failed" | "blocked" | "cancelled";

// The same gesture vocabulary as recording and review (see recording-action-icon).
const ACTION_ICON: Record<StoryActionKind, typeof CircleDot> = {
  tap: Hand,
  type: Keyboard,
  verify: Eye,
  screenshot: Camera,
  wait: Clock,
  scroll: MoveUpRight,
  open: AppWindow,
  check: ListChecks,
  other: CircleDot,
};

const PILL: Record<RunStoryStatus, RunState> = {
  running: "running",
  passed: "passed",
  review: "review",
  failed: "failed",
  blocked: "blocked",
  cancelled: "cancelled",
};

function StateMark({ state, stopped }: { state: StoryState; stopped?: boolean }) {
  // A run that could not run stopped on Relay or the device, not on the app:
  // the step wears the banner's amber instead of a red verdict.
  if (state === "failed" && stopped)
    return (
      <CircleAlert className="size-4 shrink-0 text-warning-foreground" aria-label="Stopped here" />
    );
  if (state === "passed")
    return <CircleCheck className="size-4 shrink-0 text-success" aria-label="Done" />;
  if (state === "failed")
    return <CircleX className="size-4 shrink-0 text-destructive" aria-label="Failed" />;
  if (state === "running")
    return (
      <LoaderCircle
        className="size-4 shrink-0 animate-spin text-info motion-reduce:animate-none"
        aria-label="Running"
      />
    );
  return <Circle className="size-4 shrink-0 text-muted-foreground/60" aria-label="Waiting" />;
}

/** Natural pixel size of an image URL, once it has loaded. */
function useNaturalSize(src?: string): { width: number; height: number } | undefined {
  const [size, setSize] = useState<{ src: string; width: number; height: number }>();
  useEffect(() => {
    if (!src) return;
    const image = new Image();
    image.onload = () => setSize({ src, width: image.naturalWidth, height: image.naturalHeight });
    image.src = src;
    return () => {
      image.onload = null;
    };
  }, [src]);
  return size && size.src === src && size.width > 0 ? size : undefined;
}

function useBlobUrl(blob?: Blob): string | undefined {
  const [image, setImage] = useState<{ blob: Blob; url: string }>();
  useEffect(() => {
    if (!blob) return setImage(undefined);
    const next = URL.createObjectURL(blob);
    setImage({ blob, url: next });
    return () => URL.revokeObjectURL(next);
  }, [blob]);
  return image?.blob === blob ? image?.url : undefined;
}

export function RunStoryView({
  header,
  embedded = false,
  livePreview,
  outlineHeader,
  status,
  title,
  meta,
  steps,
  loadFrame,
  frameSource,
  latestFrame,
  captures,
  onReview,
  actions,
  footer,
  runId,
  finishedAt,
  video,
  crumbs,
  summary,
  notice,
  navigation,
}: {
  header?: ReactNode;
  embedded?: boolean;
  /** Passive live pixels, with the current captured frame as an honest fallback. */
  livePreview?(fallback?: ReactNode): ReactNode;
  outlineHeader?: ReactNode;
  status: RunStoryStatus;
  title: string;
  /** Small links above the title (Results · View Test). */
  crumbs?: ReactNode;
  /** One sentence about the outcome, under the title. */
  summary?: ReactNode;
  /** Replay progress, failure details and similar, above the steps. */
  notice?: ReactNode;
  navigation?: ReactNode;
  meta: readonly (string | undefined)[];
  steps: readonly StoryStep[];
  loadFrame?(path: string): Promise<Blob>;
  /** A ready URL for a frame (inline evidence); takes precedence over loadFrame. */
  frameSource?(path: string): string | undefined;
  /** Live: follow the newest frame until the person picks a step. */
  latestFrame?: string;
  captures?: readonly CaptureReviewItem[];
  onReview?(item: CaptureReviewItem, action: CaptureReviewAction): Promise<void> | void;
  actions?: ReactNode;
  footer?: ReactNode;
  runId?: string;
  finishedAt?: number;
  /** A saved run's recording; the stage can switch to it, following the selected step. */
  video?: {
    media: ReportVideoMedia;
    intervalFor(actionId: string): ReportVideoInterval | undefined;
  };
}) {
  const allActions = useMemo(() => steps.flatMap((step) => step.actions), [steps]);
  const [pinned, setPinned] = useState<string>();
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [stage, setStage] = useState<"screenshot" | "video">("screenshot");
  const selected =
    allActions.find((action) => action.id === pinned) ??
    [...allActions].reverse().find((action) => action.framePath);
  const framePath =
    pinned && selected?.framePath ? selected.framePath : (latestFrame ?? selected?.framePath);
  const direct = framePath ? frameSource?.(framePath) : undefined;
  const frame = useQuery({
    queryKey: ["run-story", "frame", runId ?? "live", framePath],
    queryFn: () => loadFrame!(framePath!),
    enabled: Boolean(loadFrame && framePath && !direct),
    staleTime: Infinity,
    retry: 1,
  });
  const blobUrl = useBlobUrl(direct ? undefined : frame.data);
  const url = direct ?? blobUrl;
  const loadingFrame = Boolean(loadFrame && framePath && !direct && !frame.isError && !blobUrl);
  const capture = captures?.find((item) => item.framePath && item.framePath === framePath);
  const currentStep = steps.find((step) => step.state === "running");
  const currentRow = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (status === "running" && !pinned) currentRow.current?.scrollIntoView?.({ block: "nearest" });
  }, [currentStep?.id, status, pinned]);
  const foldFor = (step: StoryStep) =>
    visibleActions(step, {
      live: status === "running",
      open: expanded.has(step.id),
      keep: (action) =>
        action.id === selected?.id ||
        Boolean(captures?.some((item) => item.framePath && item.framePath === action.framePath)),
    });
  const target = selected?.target && selected.framePath === framePath ? selected.target : undefined;
  // The video follows the chosen step; before any choice it starts at the beginning.
  const videoInterval = video && pinned ? video.intervalFor(pinned) : undefined;
  const natural = useNaturalSize(url);
  // Tall captures are phones (or mobile-sized browsers): show them in a device
  // bezel so a run reads as "on a phone" at a glance, like the map does.
  const phone = Boolean(natural && natural.height / natural.width >= 1.6);
  const ring = natural && target ? <TargetRing size={natural} target={target} /> : null;
  const viewer = url ? (
    <EvidenceImageViewer
      key={`${runId}:${framePath}`}
      frame={{
        id: framePath ?? "current",
        title: "Screen at this step",
        media: { kind: "image", src: url },
      }}
      {...(phone ? { className: "block size-full object-contain" } : {})}
      onError={() => {}}
    />
  ) : null;
  const capturedScreen = (
    <WorkspaceScreenshot>
      {url && phone && natural ? (
        <div
          data-slot="run-device-bezel"
          className="relative aspect-(--device-ratio) h-full max-h-full max-w-full overflow-hidden rounded-4xl border-10 border-bezel bg-bezel shadow-xl"
          style={{ "--device-ratio": `${natural.width} / ${natural.height}` } as CSSProperties}
        >
          <div className="relative size-full overflow-hidden rounded-3xl bg-card">
            {ring}
            {viewer}
          </div>
        </div>
      ) : url ? (
        <>
          {ring}
          {viewer}
        </>
      ) : loadingFrame ? (
        <div
          role="status"
          aria-label="Loading recorded screen"
          aria-busy="true"
          className="h-full w-full rounded-lg bg-muted/15 ring-1 ring-border/30"
        />
      ) : framePath && frame.isError ? (
        <ScreenshotPlaceholder
          title="Screenshot couldn’t load"
          detail="It was saved with the run; loading it failed."
          action={
            <Button variant="outline" size="sm" onClick={() => void frame.refetch()}>
              Retry screenshot
            </Button>
          }
        />
      ) : (
        <ScreenshotPlaceholder
          title={
            status === "running"
              ? "Starting…"
              : status === "blocked" && !allActions.some((action) => action.framePath)
                ? "The app never loaded"
                : "No screenshot for this step"
          }
          detail={
            status === "running"
              ? "The first screen appears as soon as the run reaches it."
              : status === "blocked" && !allActions.some((action) => action.framePath)
                ? "Relay stopped before it could see a screen. Fix the problem on the left and run again."
                : "Relay didn’t save a screen for this step. Choose another step to see its screen."
          }
        />
      )}
    </WorkspaceScreenshot>
  );

  return (
    <section className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden" aria-label="Run">
      {embedded
        ? null
        : (header ?? (
            <TestWorkspaceHeader
              title={title}
              actions={actions}
              context={
                crumbs ? (
                  <nav aria-label="Breadcrumb" className="flex items-center gap-2">
                    {crumbs}
                  </nav>
                ) : undefined
              }
            >
              <span role="status">
                <StatusPill state={PILL[status]} size="md" />
              </span>
              <span>{meta.filter(Boolean).join(" · ")}</span>
              {summary ? <span>{summary}</span> : null}
            </TestWorkspaceHeader>
          ))}
      {navigation}
      <TestWorkspace
        layout={status === "running" ? "live" : "sidebar"}
        outline={
          <>
            {outlineHeader}
            {notice ? (
              <div className="grid gap-2 border-b border-border px-5 py-3 empty:hidden">
                {notice}
              </div>
            ) : null}
            <ol
              className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto px-3 py-3"
              aria-label="Steps"
            >
              {steps.length === 0 ? (
                <li className="px-2 py-6 text-sm text-muted-foreground">
                  {status === "running" ? "Waiting for the first step…" : "No steps were recorded."}
                </li>
              ) : null}
              {steps.map((step, index) => (
                <li
                  key={step.id}
                  ref={step.id === currentStep?.id ? currentRow : undefined}
                  aria-current={step.id === currentStep?.id ? "step" : undefined}
                  className={`mb-3 min-w-0 rounded-lg ${step.state === "running" ? "bg-accent/60 ring-1 ring-info/30" : ""}`}
                >
                  <StepDetails
                    live={status === "running"}
                    state={step.state}
                    heading={
                      <div className="flex items-start gap-2 px-2 py-1.5">
                        {steps.length > 1 ? (
                          <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center text-xs tabular-nums text-muted-foreground">
                            {index + 1}
                          </span>
                        ) : null}
                        <span className="min-w-0 flex-1 text-sm font-semibold leading-6">
                          {step.title}
                        </span>
                        {status === "running" ? (
                          <span className="mt-1">
                            <StateMark state={step.state} />
                          </span>
                        ) : null}
                        {step.durationMs ? (
                          <span className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                            {formatDuration(step.durationMs)}
                          </span>
                        ) : null}
                      </div>
                    }
                  >
                    <ul className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-0.5">
                      {foldFor(step).shown.map((action) => (
                        <ActionRow
                          stopped={status === "blocked"}
                          key={action.id}
                          action={action}
                          selected={selected?.id === action.id && Boolean(pinned)}
                          shown={
                            selected?.id === action.id &&
                            (Boolean(pinned) ||
                              (!livePreview &&
                                Boolean(framePath) &&
                                selected.framePath === framePath))
                          }
                          capture={captures?.find(
                            (item) => item.framePath && item.framePath === action.framePath,
                          )}
                          onSelect={() => setPinned(action.id === pinned ? undefined : action.id)}
                        />
                      ))}
                      <FoldToggle
                        step={step}
                        folded={foldFor(step).hidden}
                        open={expanded.has(step.id)}
                        onToggle={() =>
                          setExpanded((current) => {
                            const next = new Set(current);
                            if (next.has(step.id)) next.delete(step.id);
                            else next.add(step.id);
                            return next;
                          })
                        }
                      />
                    </ul>
                  </StepDetails>
                </li>
              ))}
            </ol>
            {footer ? <footer className="border-t border-border px-5 py-3">{footer}</footer> : null}
          </>
        }
        preview={
          <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col items-center gap-4 overflow-hidden bg-stage p-4">
            {video && !livePreview ? (
              <div
                role="group"
                aria-label="Stage view"
                className="flex shrink-0 items-center gap-0.5 self-center rounded-lg border border-border bg-muted/30 p-0.5"
              >
                {(
                  [
                    ["screenshot", "Screenshot"],
                    ["video", "Video"],
                  ] as const
                ).map(([id, label]) => (
                  <Button
                    key={id}
                    size="sm"
                    variant={stage === id ? "secondary" : "ghost"}
                    aria-pressed={stage === id}
                    onClick={() => setStage(id)}
                  >
                    {label}
                  </Button>
                ))}
              </div>
            ) : null}
            {video && !livePreview && stage === "video" ? (
              <div className="grid w-full max-w-4xl min-h-0 flex-1 content-center">
                <ReportVideoInspector
                  video={video.media}
                  {...(videoInterval ? { interval: videoInterval } : {})}
                />
              </div>
            ) : livePreview && !pinned ? (
              livePreview(framePath ? capturedScreen : undefined)
            ) : (
              capturedScreen
            )}
            {livePreview && pinned ? (
              <div className="flex w-full shrink-0 flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-muted-foreground">Captured screenshot</span>
                <Button variant="outline" size="sm" onClick={() => setPinned(undefined)}>
                  Live device
                </Button>
              </div>
            ) : null}
            {capture && stage === "screenshot" ? (
              <CaptureBar
                item={capture}
                {...(runId ? { runId } : {})}
                {...(finishedAt ? { finishedAt } : {})}
                {...(onReview ? { onReview } : {})}
              />
            ) : null}
          </div>
        }
      />
    </section>
  );
}

/** Kinds that confirm what Relay saw rather than what the person did. */
const DETAIL_KINDS = new Set<StoryActionKind>(["verify", "wait", "screenshot", "other"]);

/**
 * A finished step reads as what the person would do (tap, type, check);
 * passing look-ups, waits and plain screenshots fold behind one disclosure.
 * Failures, review items and the shown action always stay visible.
 */
export function visibleActions(
  step: StoryStep,
  options: { live: boolean; open: boolean; keep(action: StoryAction): boolean },
): { shown: StoryAction[]; hidden: number } {
  if (options.live) return { shown: step.actions, hidden: 0 };
  const quiet = (action: StoryAction) =>
    DETAIL_KINDS.has(action.kind) && action.state === "passed" && !options.keep(action);
  const folded = step.actions.filter(quiet).length;
  // Never fold a step down to nothing, and never hide a single row behind a toggle.
  if (folded < 2 || folded === step.actions.length) return { shown: step.actions, hidden: 0 };
  if (options.open) return { shown: step.actions, hidden: folded };
  return { shown: step.actions.filter((action) => !quiet(action)), hidden: folded };
}

function FoldToggle({
  step,
  folded,
  open,
  onToggle,
}: {
  step: StoryStep;
  folded: number;
  open: boolean;
  onToggle(): void;
}) {
  if (!folded) return null;
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        aria-label={
          open
            ? `Hide ${folded} details in ${step.title}`
            : `Show ${folded} more details in ${step.title}`
        }
        onClick={onToggle}
        className="flex w-full items-center gap-2.5 rounded-md py-1 pr-2 pl-9 text-left text-xs text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
      >
        <ChevronRight
          aria-hidden="true"
          className={`size-3.5 shrink-0 transition-transform motion-reduce:transition-none ${open ? "rotate-90" : ""}`}
        />
        {open ? "Hide details" : `${folded} checks and screenshots`}
      </button>
    </li>
  );
}

/** Rings what Relay pressed, aligned to the object-contain screenshot beneath. */
function TargetRing({
  size,
  target,
}: {
  size: { width: number; height: number };
  target: NonNullable<StoryAction["target"]>;
}) {
  const cx = target.x + target.width / 2;
  const cy = target.y + target.height / 2;
  const r = Math.max(14, Math.min(target.width, target.height) * 0.35, size.width * 0.012);
  return (
    <svg
      role="img"
      aria-label="Where Relay tapped"
      data-slot="run-tap-target"
      className="pointer-events-none absolute inset-0 z-10 size-full"
      viewBox={`0 0 ${size.width} ${size.height}`}
      preserveAspectRatio="xMidYMid meet"
    >
      <rect
        x={target.x}
        y={target.y}
        width={target.width}
        height={target.height}
        rx="6"
        className="fill-info/10 stroke-info"
        strokeWidth="2"
        vectorEffect="non-scaling-stroke"
      />
      <circle
        cx={cx}
        cy={cy}
        r={r}
        className="fill-info/25 stroke-info motion-reduce:hidden"
        strokeWidth="2"
        vectorEffect="non-scaling-stroke"
      >
        <animate
          attributeName="r"
          values={`${r * 0.6};${r * 1.4}`}
          dur="1.4s"
          repeatCount="indefinite"
        />
        <animate attributeName="opacity" values="1;0" dur="1.4s" repeatCount="indefinite" />
      </circle>
      <circle cx={cx} cy={cy} r={Math.max(4, r * 0.3)} className="fill-info" />
    </svg>
  );
}

function StepDetails({
  live,
  state,
  heading,
  children,
}: {
  live: boolean;
  state: StoryState;
  heading: ReactNode;
  children: ReactNode;
}) {
  if (!live)
    return (
      <>
        {heading}
        {children}
      </>
    );
  return (
    <details open={state === "running"} className="group/step">
      <summary className="relative cursor-pointer list-none rounded-lg pr-3 outline-none hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        {heading}
        <ChevronRight
          aria-hidden="true"
          className="absolute top-3 right-0 size-3 text-muted-foreground group-open/step:rotate-90"
        />
      </summary>
      {children}
    </details>
  );
}

function captureBadge(item?: CaptureReviewItem): string | undefined {
  if (!item) return undefined;
  if (item.status === "accepted")
    return decidedByReference(item.decidedBy)
      ? (item.reference?.changeRatio ?? 0) > 0
        ? "Matches reference within tolerance"
        : "Matches reference"
      : "Looks correct";
  if (item.status === "issue") return "Issue reported";
  if (item.reference?.state === "changed")
    return `Changed ${Math.max(0.1, (item.reference.changeRatio ?? 0) * 100).toFixed(1)}%`;
  if (item.reference?.state === "incomparable") return "Cannot compare · review needed";
  // Pending is the default: the header already counts screenshots to review.
  return undefined;
}

function ActionRow({
  action,
  selected,
  shown,
  capture,
  stopped,
  onSelect,
}: {
  stopped?: boolean;
  action: StoryAction;
  selected: boolean;
  /** The step whose screenshot the stage shows, pinned or not, stays highlighted. */
  shown: boolean;
  capture?: CaptureReviewItem;
  onSelect(): void;
}) {
  const Icon = ACTION_ICON[action.kind];
  const badge = captureBadge(capture);
  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        disabled={!action.framePath}
        aria-pressed={selected}
        className={`flex w-full min-w-0 items-center gap-2.5 rounded-md py-1.5 pr-2 pl-9 text-left text-sm transition-colors focus-visible:outline-2 focus-visible:outline-ring enabled:hover:bg-accent/50 ${
          selected || shown ? "bg-accent" : ""
        }`}
      >
        <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="block truncate">{action.label}</span>
          {action.detail ? (
            <span className="block truncate text-xs text-muted-foreground">{action.detail}</span>
          ) : null}
        </span>
        {badge ? (
          <span
            className={`shrink-0 rounded-sm px-1.5 py-0.5 text-xs font-medium ${
              capture?.status === "accepted"
                ? "bg-success/15 text-success-foreground"
                : capture?.status === "issue"
                  ? "bg-destructive/15 text-destructive"
                  : "bg-warning/15 text-warning-foreground"
            }`}
          >
            {badge}
          </span>
        ) : action.durationMs !== undefined ? (
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            {formatDuration(action.durationMs)}
          </span>
        ) : null}
        <StateMark state={action.state} stopped={stopped} />
      </button>
    </li>
  );
}

function CaptureBar({
  item,
  runId,
  finishedAt,
  onReview,
}: {
  item: CaptureReviewItem;
  runId?: string;
  finishedAt?: number;
  onReview?(item: CaptureReviewItem, action: CaptureReviewAction): Promise<void> | void;
}) {
  const [busy, setBusy] = useState(false);
  const decide = async (action: CaptureReviewAction) => {
    setBusy(true);
    try {
      await onReview?.(item, action);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="grid w-full max-w-xl justify-items-center gap-2">
      {runId ? (
        <ReferenceCompareLine runId={runId} item={item} {...(finishedAt ? { finishedAt } : {})} />
      ) : null}
      {item.status === "pending" && onReview ? (
        <div className="flex gap-2">
          <Button size="sm" disabled={busy} onClick={() => void decide("accept")}>
            <Check aria-hidden="true" /> Looks correct
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void decide("accept-as-reference")}
          >
            Accept as reference
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void decide("report-issue")}
          >
            <Flag aria-hidden="true" /> Report issue
          </Button>
        </div>
      ) : null}
    </div>
  );
}
