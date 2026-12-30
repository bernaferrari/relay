import {
  useEffect,
  useRef,
  useState,
  type PointerEvent,
  type RefObject,
  type WheelEvent,
} from "react";
import { containedFrameRect } from "../data/live-frame-geometry";
import { TAP_FEEDBACK_VISIBLE_MS, type TapFeedback } from "./live-tap-feedback";
import type { LiveTargetInput } from "../data/live-target-session";

type Point = { x: number; y: number };

export function useLivePointer({
  canvasRef,
  interactive,
  busy,
  browserKeyboard,
  captureKeyboard,
  send,
}: {
  canvasRef: RefObject<HTMLCanvasElement | null>;
  interactive: boolean;
  busy: boolean;
  browserKeyboard: RefObject<boolean>;
  captureKeyboard: boolean;
  send(input: LiveTargetInput): Promise<boolean>;
}) {
  const [tap, setTap] = useState<TapFeedback>();
  const tapSequence = useRef(0);
  const pointerStart = useRef<Point | undefined>(undefined);
  const wheel = useRef<{ point: Point; x: number; y: number } | undefined>(undefined);
  const wheelTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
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
    browserKeyboard.current = captureKeyboard;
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

  function cancelPointer() {
    pointerStart.current = undefined;
  }
  function resetGestures() {
    if (wheelTimer.current) clearTimeout(wheelTimer.current);
    wheelTimer.current = undefined;
    wheel.current = undefined;
    cancelPointer();
  }
  return { tap, pointerDown, pointerUp, wheelTarget, cancelPointer, resetGestures };
}
