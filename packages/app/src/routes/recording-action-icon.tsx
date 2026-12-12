import {
  ArrowLeft,
  Camera,
  CircleCheck,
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

function actionIcon(action: ReviewAction): readonly [typeof Keyboard, string] {
  if (action.stepCount === 0) return [Camera, "Check (screenshot only)"];
  switch (action.kind) {
    case "expect":
      return [CircleCheck, "Check"];
    case "tap":
      return [Hand, "Tap"];
    case "swipe":
      return [MoveUpRight, "Swipe"];
    case "type":
      return [Keyboard, "Text entry"];
    case "press-key":
      return [Keyboard, "Press a key"];
    case "key": {
      const icon = /back/iu.test(action.intent)
        ? ArrowLeft
        : /recent/iu.test(action.intent)
          ? Square
          : /home/iu.test(action.intent)
            ? Circle
            : Keyboard;
      return [icon, "Press a key"];
    }
    case "wait-for":
      return [Clock, "Wait"];
    default:
      return action.kind === "mixed" || action.stepCount > 1
        ? [Layers, `${action.stepCount} actions in one step`]
        : [CircleDot, "Action"];
  }
}

export function RecordingActionIcon({ action }: { action: ReviewAction }) {
  const [Icon, kind] = actionIcon(action);
  return (
    <span title={kind} className="inline-flex shrink-0">
      <Icon className="size-4 text-muted-foreground" aria-hidden="true" />
    </span>
  );
}
