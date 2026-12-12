/** @jsxImportSource react */
import { Button } from "@relay/ui-react/components/button";
import { Input } from "@relay/ui-react/components/input";
import {
  ArrowUp,
  ChevronLeft,
  Circle,
  Square,
  MonitorSmartphone,
  LoaderCircle,
  Expand,
  Minimize2,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useId,
  type KeyboardEvent,
  type ClipboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
  type WheelEvent,
} from "react";
import { containedFrameRect } from "../data/live-frame-geometry";
export { containedFrameRect } from "../data/live-frame-geometry";
import { LiveTapFeedback, TAP_FEEDBACK_VISIBLE_MS, type TapFeedback } from "./live-tap-feedback";
import { useLivePreviewFullscreen } from "./use-live-preview-fullscreen";
import { useLiveKeyboardQueue } from "./use-live-keyboard-queue";
import type {
  LiveTargetBrowserContext,
  LiveTargetInput,
  LiveTargetStatus,
} from "../data/live-target-session";

type Point = { x: number; y: number };

export function LiveTargetCanvas({
  canvasRef,
  onCanvasChange,
  status,
  issue,
  busy,
  busyLabel = "Sending input…",
  inputEnabled = true,
  controlNotice,
  targetTitle,
  targetDetail,
  browserContext,
  send,
  recording = true,
  helpText,
  layout = "stage",
  overlay,
  toolbar,
  showTargetDetails = true,
  targetPlatform,
  inputScope,
  recoveryAction,
  issueAction,
  browserFit = "width",
  directBrowser = targetPlatform === "browser" || Boolean(browserContext),
}: {
  canvasRef: RefObject<HTMLCanvasElement | null>;
  onCanvasChange?: (canvas: HTMLCanvasElement | null) => void;
  status: LiveTargetStatus;
  issue?: string;
  busy: boolean;
  busyLabel?: string;
  inputEnabled?: boolean;
  controlNotice?: ReactNode;
  targetTitle: string;
  targetDetail: string;
  browserContext?: LiveTargetBrowserContext;
  send(input: LiveTargetInput): Promise<boolean>;
  recording?: boolean;
  helpText?: string;
  layout?: "stage" | "rail";
  overlay?: ReactNode;
  toolbar?: ReactNode;
  showTargetDetails?: boolean;
  targetPlatform?: string;
  inputScope?: string;
  recoveryAction?: ReactNode;
  issueAction?: ReactNode;
  directBrowser?: boolean;
  browserFit?: "width" | "contain";
}) {
  const [text, setText] = useState("");
  const [tap, setTap] = useState<TapFeedback>();
  const tapSequence = useRef(0);
  const fullscreen = useLivePreviewFullscreen();
  const helpId = `${useId()}-help`;
  const textInputId = `live-target-text-${useId().replaceAll(":", "")}`;
  const pointerStart = useRef<Point | undefined>(undefined);
  const wheel = useRef<{ point: Point; x: number; y: number } | undefined>(undefined);
  const wheelTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const browserKeyboard = useRef(false);
  const composing = useRef(false);
  const attachCanvas = useCallback(
    (node: HTMLCanvasElement | null) => {
      if (onCanvasChange) onCanvasChange(node);
      canvasRef.current = node;
    },
    [canvasRef, onCanvasChange],
  );
  const streaming = status === "streaming";
  const interactive = streaming && inputEnabled;
  const keyboard = useLiveKeyboardQueue({
    browser: directBrowser,
    enabled: interactive,
    busy,
    scope: inputScope ?? browserContext?.sessionId ?? targetTitle,
    send,
  });
  const help =
    helpText !== ""
      ? (helpText ??
        (recording
          ? "Click, drag, scroll, or type here. Relay records each supported interaction in this test. Enter and Backspace are supported keys."
          : "Click, drag, scroll, or type. Enter and Backspace are supported keys."))
      : undefined;

  useEffect(
    () => () => {
      if (wheelTimer.current) clearTimeout(wheelTimer.current);
    },
    [],
  );

  useEffect(() => {
    if (!tap || tap.state === "sending") return;
    const timer = setTimeout(
      () => setTap((current) => (current === tap ? undefined : current)),
      TAP_FEEDBACK_VISIBLE_MS,
    );
    return () => clearTimeout(timer);
  }, [tap]);

  function insideFrame(event: { clientX: number; clientY: number }): boolean {
    const canvas = canvasRef.current;
    if (!canvas?.width || !canvas.height) return false;
    const rect = containedFrameRect(canvas.getBoundingClientRect(), canvas.width, canvas.height);
    return (
      event.clientX >= rect.left &&
      event.clientX < rect.left + rect.width &&
      event.clientY >= rect.top &&
      event.clientY < rect.top + rect.height
    );
  }

  function point(event: { clientX: number; clientY: number }): Point {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const drawn = containedFrameRect(canvas.getBoundingClientRect(), canvas.width, canvas.height);
    return {
      x: Math.max(
        0,
        Math.min(
          canvas.width - 1,
          Math.round(((event.clientX - drawn.left) / drawn.width) * canvas.width),
        ),
      ),
      y: Math.max(
        0,
        Math.min(
          canvas.height - 1,
          Math.round(((event.clientY - drawn.top) / drawn.height) * canvas.height),
        ),
      ),
    };
  }

  function pointerDown(event: PointerEvent<HTMLCanvasElement>) {
    pointerStart.current = undefined;
    if (!interactive || busy || !insideFrame(event)) return;
    browserKeyboard.current = Boolean(directBrowser && recording);
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    pointerStart.current = point(event);
  }

  function pointerUp(event: PointerEvent<HTMLCanvasElement>) {
    const start = pointerStart.current;
    if (!interactive || busy || !start) return;
    const end = point(event);
    pointerStart.current = undefined;
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    if (Math.hypot(dx, dy) < 10) {
      const canvas = event.currentTarget;
      const id = ++tapSequence.current;
      setTap({ id, x: end.x / canvas.width, y: end.y / canvas.height, state: "sending" });
      const settle = (state: TapFeedback["state"]) =>
        setTap((current) => (current?.id === id ? { ...current, state } : current));
      void send({ kind: "touch", action: "up", x: end.x, y: end.y }).then(
        (delivered) => settle(delivered === true ? "sent" : "unconfirmed"),
        () => settle("unconfirmed"),
      );
      return;
    }
    void send({ kind: "scroll", x: start.x, y: start.y, scrollX: dx, scrollY: dy });
  }

  function wheelTarget(event: WheelEvent<HTMLCanvasElement>) {
    if (!interactive || busy || !insideFrame(event)) return;
    event.preventDefault();
    const origin = point(event);
    const pending = wheel.current ?? { point: origin, x: 0, y: 0 };
    pending.x -= event.deltaX;
    pending.y -= event.deltaY;
    wheel.current = pending;
    if (wheelTimer.current) clearTimeout(wheelTimer.current);
    wheelTimer.current = setTimeout(() => {
      const gesture = wheel.current;
      wheel.current = undefined;
      if (!gesture || Math.hypot(gesture.x, gesture.y) < 2) return;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const endX = Math.max(1, Math.min(canvas.width - 1, gesture.point.x + gesture.x));
      const endY = Math.max(1, Math.min(canvas.height - 1, gesture.point.y + gesture.y));
      void send({
        kind: "scroll",
        x: gesture.point.x,
        y: gesture.point.y,
        scrollX: endX - gesture.point.x,
        scrollY: endY - gesture.point.y,
      });
    }, 140);
  }

  function keyTarget(event: KeyboardEvent<HTMLCanvasElement>) {
    if (!interactive || composing.current || event.metaKey || event.ctrlKey || event.altKey) return;
    if (browserKeyboard.current && event.key === "Escape") {
      browserKeyboard.current = false;
      if (!fullscreen.expanded) fullscreen.trigger.current?.focus({ preventScroll: true });
      return;
    }
    if (browserKeyboard.current && event.key === "Tab" && !event.shiftKey) {
      event.preventDefault();
      keyboard.enqueue({ kind: "key", key: "tab" });
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      keyboard.enqueue({ kind: "key", key: "enter" });
      return;
    }
    if (event.key === "Backspace") {
      event.preventDefault();
      keyboard.enqueue({ kind: "key", key: "backspace" });
      return;
    }
    if (event.key.length === 1) {
      event.preventDefault();
      keyboard.enqueue({ kind: "key", key: "enter", text: event.key });
    }
  }

  function pasteTarget(event: ClipboardEvent<HTMLCanvasElement>) {
    if (!interactive) return;
    const value = event.clipboardData.getData("text");
    if (!value) return;
    event.preventDefault();
    keyboard.enqueue({ kind: "key", key: "enter", text: value });
  }

  function typeText() {
    const value = text;
    if (!value || busy || !interactive) return;
    void send({ kind: "key", key: "enter", text: value })
      .then((delivered) => {
        // Keep the draft visible when the transport rejects or recording cannot
        // accept the interaction. Clearing on an attempted send made text look
        // successfully recorded when it had actually been lost.
        if (delivered === true) setText((current) => (current === value ? "" : current));
      })
      .catch(() => {
        /* The caller presents the delivery error; keep the draft. */
      });
  }

  const rail = layout === "rail";
  const expandedBrowser = directBrowser && fullscreen.expanded;
  function toggleFullscreen() {
    if (wheelTimer.current) clearTimeout(wheelTimer.current);
    wheelTimer.current = undefined;
    wheel.current = undefined;
    pointerStart.current = undefined;
    fullscreen.setExpanded((value) => !value);
  }

  return (
    <dialog
      ref={fullscreen.surface}
      open
      role={fullscreen.expanded ? "dialog" : "group"}
      aria-label={fullscreen.expanded ? `Live control: ${targetTitle}` : undefined}
      onCancel={(event) => {
        event.preventDefault();
        if (fullscreen.expanded) toggleFullscreen();
      }}
      className={
        fullscreen.expanded
          ? "fixed inset-0 m-0 grid h-dvh w-screen max-h-none max-w-none grid-rows-[minmax(0,1fr)_auto_auto] overflow-hidden border-0 bg-background p-4 text-foreground backdrop:bg-background/80"
          : directBrowser && recording && streaming && !rail
            ? "relative m-0 grid h-full min-h-0 w-full content-start grid-rows-[minmax(0,auto)_auto_auto] border-0 bg-transparent p-0 text-foreground"
            : rail
              ? "relative m-0 flex h-full min-h-0 w-full flex-col border-0 bg-transparent p-0 text-foreground"
              : "relative m-0 grid h-full min-h-0 w-full grid-rows-[minmax(0,1fr)_auto_auto] border-0 bg-transparent p-0 text-foreground"
      }
    >
      <div
        className={
          directBrowser
            ? expandedBrowser || browserFit === "contain"
              ? "relative flex min-h-0 items-center justify-center overflow-hidden bg-muted/40 p-3"
              : recording
                ? "relative flex min-h-0 items-start justify-center overflow-hidden rounded-t-lg bg-muted/40 p-px"
                : "relative flex min-h-0 items-start justify-center overflow-auto bg-muted/40 p-4"
            : rail && !fullscreen.expanded
              ? "relative flex min-h-80 flex-1 items-center justify-center overflow-hidden bg-muted/40"
              : "relative flex min-h-0 items-center justify-center overflow-visible p-3"
        }
      >
        <canvas
          ref={attachCanvas}
          data-slot="capture-live-target"
          className={
            directBrowser && !expandedBrowser && browserFit === "width"
              ? `my-auto block h-auto ${recording ? "w-auto max-h-full max-w-full" : "w-full"} shrink-0 rounded-lg shadow-md ring-1 ring-border outline-none focus-visible:ring-2 focus-visible:ring-ring`
              : "h-full max-h-full max-w-full min-h-0 min-w-0 touch-none object-contain"
          }
          aria-label={`Interactive Device: ${targetTitle}`}
          aria-describedby={help ? helpId : undefined}
          tabIndex={interactive ? 0 : -1}
          aria-disabled={!interactive || busy}
          aria-busy={busy}
          onPointerDown={pointerDown}
          onPointerUp={pointerUp}
          onPointerCancel={() => {
            pointerStart.current = undefined;
          }}
          onWheel={wheelTarget}
          onBlur={() => {
            browserKeyboard.current = false;
          }}
          aria-description={
            directBrowser && recording
              ? "After clicking the page, Tab moves between fields. Escape returns to recording controls."
              : undefined
          }
          onKeyDown={keyTarget}
          onPaste={pasteTarget}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={(event) => {
            composing.current = false;
            if (!interactive || !event.data) return;
            keyboard.enqueue({ kind: "key", key: "enter", text: event.data });
          }}
        />
        {!streaming ? (
          <div
            className="absolute inset-0 z-10 flex items-center justify-center bg-background p-8 text-center text-foreground"
            role="status"
          >
            <div className="flex max-w-sm flex-col items-center gap-2">
              <span
                className="mb-3 grid size-11 place-items-center rounded-full bg-muted text-muted-foreground [&>svg]:size-5"
                aria-hidden="true"
              >
                {issue ? (
                  <MonitorSmartphone />
                ) : (
                  <LoaderCircle className="animate-spin motion-reduce:animate-none" />
                )}
              </span>
              <h2 className="text-base font-medium">
                {issue ? "Live view unavailable" : "Connecting to live view…"}
              </h2>
              <p className="text-sm leading-relaxed text-muted-foreground">
                {issue && /failed to fetch|networkerror|load failed/iu.test(issue)
                  ? "Relay lost the connection. Reconnect to restore the live view."
                  : issue &&
                      /iOS preview.*(?:cooling down|still stopping|became stale)|safe iOS preview producer ended/iu.test(
                        issue,
                      )
                    ? "The live view stopped. Reconnect to restore it."
                    : (issue ?? "The app will appear here once connected.")}
              </p>
              {issue && recoveryAction ? <div className="mt-4">{recoveryAction}</div> : null}
            </div>
          </div>
        ) : null}
        {streaming && !busy && tap?.state !== "sending" ? overlay : null}
        {streaming && tap ? <LiveTapFeedback key={tap.id} canvasRef={canvasRef} tap={tap} /> : null}
        {streaming && ((busy && tap?.state !== "sending") || controlNotice) ? (
          <div className="pointer-events-none absolute left-3 top-3 z-20">
            <div
              className="pointer-events-auto flex items-center gap-2 rounded-lg bg-background px-3 py-2 text-sm shadow-sm ring-1 ring-border"
              role="status"
              aria-live="polite"
            >
              {busy ? (
                <>
                  <LoaderCircle
                    className="size-4 animate-spin motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                  {busyLabel}
                </>
              ) : (
                controlNotice
              )}
            </div>
          </div>
        ) : null}
        {streaming && issue ? (
          <div className="pointer-events-none absolute inset-x-3 bottom-3 z-20 flex justify-center">
            <div
              role="status"
              className="pointer-events-auto flex max-w-lg items-center gap-3 rounded-lg bg-background px-4 py-3 text-sm shadow-sm ring-1 ring-border"
            >
              <p className="min-w-0 flex-1 leading-relaxed">{issue}</p>
              {issueAction}
            </div>
          </div>
        ) : null}
      </div>

      {!directBrowser && streaming ? (
        <Button
          type="button"
          size="icon-sm"
          variant="secondary"
          ref={fullscreen.trigger}
          className="absolute right-3 top-3 z-20"
          aria-label={fullscreen.expanded ? "Exit fullscreen" : "Fullscreen live control"}
          aria-pressed={fullscreen.expanded}
          title={
            fullscreen.expanded ? "Exit fullscreen (Escape)" : "Fullscreen · fit the whole device"
          }
          onClick={toggleFullscreen}
        >
          {fullscreen.expanded ? <Minimize2 aria-hidden="true" /> : <Expand aria-hidden="true" />}
        </Button>
      ) : null}

      {!directBrowser || showTargetDetails || toolbar || recording ? (
        <div className="grid min-w-0 grid-cols-1 gap-2 border-t border-border p-2">
          {showTargetDetails ? (
            <div className="grid min-w-0 gap-0.5">
              <strong className="text-sm font-semibold">{targetTitle}</strong>
              <span className="text-xs text-muted-foreground">{targetDetail}</span>
              {browserContext ? (
                <span
                  aria-label="Current browser configuration"
                  className="break-words text-xs text-muted-foreground"
                >
                  {browserContext.engine[0]?.toUpperCase()}
                  {browserContext.engine.slice(1)} · {browserContext.viewport.width}×
                  {browserContext.viewport.height} · {browserContext.locale}
                  {browserContext.authenticationFixtureId
                    ? ` · Account reference ${browserContext.authenticationFixtureId}`
                    : ""}
                </span>
              ) : null}
            </div>
          ) : null}
          <div className="@container flex w-full flex-wrap items-center gap-2">
            {targetPlatform === "android" ? (
              <div
                role="group"
                aria-label="Android navigation"
                className="flex shrink-0 items-center gap-0.5 rounded-lg bg-muted/50 p-0.5"
              >
                {(
                  [
                    { key: "back", label: "Back", icon: ChevronLeft, help: "Go back in Android" },
                    { key: "home", label: "Home", icon: Circle, help: "Go to the home screen" },
                    { key: "recents", label: "Recents", icon: Square, help: "Show recent apps" },
                  ] as const
                ).map(({ key, label, icon: Icon, help }) => (
                  <Button
                    key={key}
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-label={`Android ${label}`}
                    title={`${label} — ${help}`}
                    disabled={busy || !interactive}
                    onClick={() => void send({ kind: "key", key })}
                  >
                    <Icon aria-hidden="true" className="size-4" />
                  </Button>
                ))}
              </div>
            ) : null}
            {expandedBrowser ? (
              <span className="text-sm text-muted-foreground" role="status">
                Recording continues. Exit fullscreen to add a check or review steps.
              </span>
            ) : (
              toolbar
            )}
            {directBrowser && recording && (streaming || fullscreen.expanded) ? (
              <Button
                type="button"
                ref={fullscreen.trigger}
                variant="ghost"
                size="sm"
                className={expandedBrowser ? "ml-auto" : "ml-auto @max-lg:size-7 @max-lg:px-0"}
                aria-label={expandedBrowser ? "Exit fullscreen" : "Fullscreen recording"}
                title={expandedBrowser ? "Exit fullscreen (Escape)" : "Fullscreen recording"}
                onClick={toggleFullscreen}
              >
                {expandedBrowser ? (
                  <>
                    <Minimize2 aria-hidden="true" />
                    Exit fullscreen
                  </>
                ) : (
                  <>
                    <Expand aria-hidden="true" />
                    <span className="hidden text-xs @lg:inline">Fullscreen</span>
                  </>
                )}
              </Button>
            ) : null}
            {!directBrowser ? (
              <>
                <label className="sr-only" htmlFor={textInputId}>
                  Text to type into the focused field
                </label>
                <Input
                  className="min-w-24 flex-1 basis-40"
                  id={textInputId}
                  value={text}
                  onChange={(event) => setText(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      typeText();
                    }
                  }}
                  placeholder="Type into the app"
                  disabled={!interactive || busy}
                  autoComplete="off"
                  maxLength={16_384}
                />
                <Button
                  type="button"
                  size="icon"
                  variant="secondary"
                  aria-label="Type text into app"
                  title="Type text into the focused field"
                  disabled={!text || !interactive || busy}
                  onClick={typeText}
                >
                  <ArrowUp className="size-4" aria-hidden="true" />
                </Button>
              </>
            ) : null}
          </div>
        </div>
      ) : null}
      {keyboard.recovery !== undefined ? (
        <div role="alert" className="grid gap-2 border-t border-border p-3 text-sm">
          <p>Typing stopped. Check the app before continuing; this text may be partly entered.</p>
          <textarea
            aria-label="Text to recover"
            readOnly
            value={keyboard.recovery}
            className="max-h-24 min-h-12 w-full rounded-md border border-input bg-background p-2 text-base"
          />
          <Button
            variant="outline"
            size="sm"
            className="justify-self-start"
            onClick={keyboard.clearRecovery}
          >
            Continue typing
          </Button>
        </div>
      ) : null}
      {help ? (
        <p id={helpId} className="px-3 pb-3 text-xs text-muted-foreground">
          {help}
        </p>
      ) : null}
    </dialog>
  );
}
