import {
  ArrowLeft,
  Camera,
  Clock,
  Hand,
  Keyboard,
  MoveUpRight,
  CircleDot,
  Circle,
  Layers,
  Square,
} from "lucide-react";
import type { ReviewAction } from "./recording-review-presentation";

export function RecordingActionIcon({ action }: { action: ReviewAction }) {
  const Icon =
    action.stepCount === 0
      ? Camera
      : action.kind === "tap"
        ? Hand
        : action.kind === "swipe"
          ? MoveUpRight
          : action.kind === "type"
            ? Keyboard
            : action.kind === "key" && /back/iu.test(action.intent)
              ? ArrowLeft
              : action.kind === "key" && /recent/iu.test(action.intent)
                ? Square
                : action.kind === "key" && /home/iu.test(action.intent)
                  ? Circle
                  : action.kind === "key"
                    ? Keyboard
                    : action.kind === "wait-for"
                      ? Clock
                      : action.kind === "mixed" || action.stepCount > 1
                        ? Layers
                        : CircleDot;
  // The row text says what the step does; hovering the icon names what kind of step it is.
  const kind =
    action.stepCount === 0
      ? "Check (screenshot only)"
      : action.kind === "tap"
        ? "Tap"
        : action.kind === "swipe"
          ? "Swipe"
          : action.kind === "type"
            ? "Type text"
            : action.kind === "key"
              ? "Press a key"
              : action.kind === "wait-for"
                ? "Wait"
                : action.kind === "mixed" || action.stepCount > 1
                  ? `${action.stepCount} actions in one step`
                  : "Action";
  return (
    <span title={kind} className="inline-flex shrink-0">
      <Icon className="size-4 text-muted-foreground" aria-hidden="true" />
    </span>
  );
}
