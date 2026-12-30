/**
 * Human-readable execution-step titles and trace glyphs.
 */
import type { RecipeStep, StepTarget } from "@relay/protocol";
import type { Glyph } from "../trace/trace.js";

export function describeTarget(t: StepTarget): string {
  if (t.relation?.kind === "following-row") {
    return `row after ${describeTarget(t.relation.anchor)}`;
  }
  if (t.identifier) return `identifier ${t.identifier}`;
  if (t.ref) return `ref ${t.ref}`;
  if (t.label) return `${t.role ? `${t.role} ` : ""}label "${t.label}"`;
  if (t.text) return `text "${t.text}"`;
  if (t.point?.relativeTo) {
    return `point inside ${describeTarget(t.point.relativeTo.target)}`;
  }
  if (t.point) return `point (${t.point.x}, ${t.point.y})`;
  return "<empty>";
}

/**
 * Sentence-style target description for `expect` steps: bare quoted label
 * (no "label" prefix), but "text ..." kept for text-contains targets, e.g.
 * `check "Sign in" visible` / `check text "Welcome" gone`.
 */
function describeExpectTarget(t: StepTarget): string {
  if (t.label) return `"${t.label}"`;
  if (t.text) return `text "${t.text}"`;
  return describeTarget(t);
}

/** Direction arrow for a swipe's dominant axis: ↓ ↑ → ← ↘ etc. */
function arrowForSwipe(from: { x: number; y: number }, to: { x: number; y: number }): string {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.abs(dy) >= Math.abs(dx)) return dy >= 0 ? "↓" : "↑";
  return dx >= 0 ? "→" : "←";
}

/** Human-readable one-line title for a step (trace + log surface). */
export function describeRecipeStep(step: RecipeStep): string {
  switch (step.kind) {
    case "tap":
      return `${step.gesture === "multi" ? `${step.tapCount ?? 2} taps` : step.gesture === "hold" ? "Hold" : "Tap"} ${describeTarget(step.target)}`;
    case "type":
      return step.target ? `Type into ${describeTarget(step.target)}` : "Type text";
    case "scroll":
      return `Scroll ${step.direction}`;
    case "reveal":
      return `Reveal ${describeTarget(step.target)}`;
    case "swipe":
      return `swipe ${arrowForSwipe(step.from, step.to)} ${Math.round(step.from.x)},${Math.round(step.from.y)} → ${Math.round(step.to.x)},${Math.round(step.to.y)}`;
    case "key":
      return `Key: ${step.key}`;
    case "hover":
      return `Hover ${describeTarget(step.target)}`;
    case "select":
      return `Select ${JSON.stringify(step.option)} in ${describeTarget(step.target)}`;
    case "press-key":
      return `Press ${[...(step.modifiers ?? []), step.key].join("+")}`;
    case "drag":
      return `Drag ${describeTarget(step.from)} to ${describeTarget(step.to)}`;
    case "upload-file":
      return step.target
        ? `Attach ${step.file} to ${describeTarget(step.target)}`
        : `Attach ${step.file}`;
    case "switch-tab":
      return step.index !== undefined
        ? `Switch to browser tab ${step.index + 1}`
        : `Switch to browser tab matching ${JSON.stringify(step.url)}`;
    case "sleep":
      return `Sleep ${step.ms}ms`;
    case "wait-for":
      return `Wait for ${describeTarget(step.target)}`;
    case "wait-response":
      return `Wait for ${describeTarget(step.target)} to finish responding`;
    case "expect":
      return `check ${describeExpectTarget(step.target)} ${step.condition}`;
    case "expect-set":
      return step.extras === "allow"
        ? `Check options include ${step.labels.join(", ")}`
        : `Check options are exactly ${step.labels.join(", ")}`;
    case "expect-screen":
      return `Reach ${step.screenTitle}`;
    case "extract":
      return `Extract ${describeTarget(step.target)} as ${step.as}`;
    case "assert-content":
      return `Check ${step.input} ${step.match} ${JSON.stringify(step.expected)}`;
    case "assert-layout":
      return `Check layout: ${describeTarget(step.first)} does not overlap ${describeTarget(step.second)}`;
    case "evaluate-semantic":
      return `Evaluate ${step.input} against ${step.criteria.length} criterion${step.criteria.length === 1 ? "" : "s"}`;
    case "act":
      return step.intent;
    case "inbox":
      return step.action === "open-link"
        ? "Open the sign-in link from the email"
        : "Enter the code from the email";
    case "evaluate-visual":
      return `Evaluate screenshot against ${step.criteria.length} visual criterion${step.criteria.length === 1 ? "" : "s"}`;
    case "identity-ignore":
      return step.name
        ? `Ignore ${step.name} for identity`
        : `Ignore region ${step.region.x},${step.region.y},${step.region.width},${step.region.height} for identity`;
    case "pause":
      return step.reason
        ? `Wait for human (${step.reason}): ${step.message}`
        : `Pause: ${step.message}`;
    case "review":
      return `Needs review · ${step.capability}`;
    case "screenshot": {
      const title = step.review?.mode === "later" ? "Capture for review" : "Screenshot";
      return step.caption ? `${title} · ${step.caption}` : title;
    }
    case "capture-surface":
      return `Capture full surface · ${step.screenTitle}`;
    case "tour":
      return `Tour ${step.originTitle || "visible"} rows${step.depth ? ` depth ${step.depth}` : ""}`;
    case "flow":
      return `Flow: ${step.flow}`;
    case "module":
      // recipeId is a frozen execution identity, not a title. It may contain
      // map IDs, compiler node kinds and revisions; exposing it in a Run report
      // makes an ordinary saved Test read like an internal stack trace.
      return "Run saved Test";
    case "branch":
      return `Branch when ${step.input} ${step.operator}${step.expected ? ` ${JSON.stringify(step.expected)}` : ""}`;
    case "repeat":
      return `Repeat saved Test ${step.count}×`;
    case "script":
      return "Transform test variables";
    case "clipboard":
      return step.action === "write"
        ? "Set clipboard text"
        : step.expect !== undefined
          ? "Check clipboard text"
          : "Read clipboard text";
    default:
      return describeDeviceStep(step);
  }
}

type AppStep = Extract<RecipeStep, { kind: "app" }>;

function describeAppStep(step: AppStep): string {
  switch (step.action) {
    case "set-locale":
      return `Set ${step.app} language to ${step.locale}`;
    case "switcher":
      return "Open app switcher";
    case "inspect":
      return `Record installed version of ${step.app}`;
    case "assert-installed":
      return `Check ${step.app} is installed${step.version ? ` (${step.version})` : ""}`;
    case "assert-not-installed":
      return `Check ${step.app} is not installed`;
    case "install":
    case "update":
      return `${step.action === "install" ? "Install" : "Update"} ${step.app} from APK`;
    case "uninstall":
      return `Uninstall ${step.app}`;
    case "background":
      return `Background ${step.app ?? "app"}`;
    case "open":
    case "close":
      return `${step.action === "open" ? "Open" : "Close"} ${step.app ?? step.url ?? "app"}`;
  }
}

const deviceActions = {
  "keyboard-dismiss": "Dismiss keyboard",
  "keyboard-enter": "Press keyboard Enter",
  lock: "Lock device",
  unlock: "Unlock device",
} satisfies Record<Extract<RecipeStep, { kind: "device" }>["action"], string>;

function unsupportedStep(step: never): never {
  const kind = (step as { kind?: string }).kind ?? "unknown";
  throw new Error(`unsupported execution step: ${kind}`);
}

function describeDeviceStep(
  step: Extract<
    RecipeStep,
    {
      kind:
        | "app"
        | "device"
        | "rotate"
        | "settings"
        | "location"
        | "permission"
        | "alert"
        | "network"
        | "logs"
        | "offline"
        | "download"
        | "media-check"
        | "audio-record"
        | "upload";
    }
  >,
): string {
  switch (step.kind) {
    case "app":
      return describeAppStep(step);
    case "device":
      return deviceActions[step.action];
    case "rotate":
      return `Rotate ${step.orientation}`;
    case "settings":
      return `Set ${step.setting} ${step.state}`;
    case "location":
      return `Set location ${step.latitude}, ${step.longitude}`;
    case "permission":
      return `${step.action} ${step.permission} permission`;
    case "alert":
      return `${step.action} system alert`;
    case "network":
      return step.action === "dump"
        ? `Capture network ${step.include ?? "summary"}`
        : "Mark network log";
    case "logs":
      return `${step.action} device logs`;
    case "offline":
      return `${step.state === "on" ? "Go" : "Leave"} offline`;
    case "download":
      return `Download ${step.file}`;
    case "media-check":
      return `Check ${step.media} ${step.file}`;
    case "audio-record":
      return `Record HTML media audio from ${describeTarget(step.target)}`;
    case "upload":
      return step.target
        ? `Upload ${step.file} to ${describeTarget(step.target)}`
        : `Upload ${step.file}`;
    default:
      return unsupportedStep(step);
  }
}

/** Trace glyphs for a step (meta-row chrome). */
export function glyphsForStep(step: RecipeStep): Glyph[] {
  switch (step.kind) {
    case "tap":
    case "key":
    case "hover":
    case "select":
    case "switch-tab":
    case "app":
    case "device":
    case "rotate":
    case "settings":
    case "location":
    case "permission":
    case "alert":
    case "offline":
      return ["tap"];
    case "type":
    case "press-key":
    case "clipboard":
      return ["type"];
    case "scroll":
    case "reveal":
    case "swipe":
    case "drag":
      return ["swipe"];
    case "upload-file":
    case "extract":
    case "flow":
    case "download":
    case "media-check":
    case "audio-record":
    case "network":
    case "logs":
    case "upload":
      return ["store"];
    case "sleep":
    case "wait-for":
    case "pause":
    case "review":
      return ["wait"];
    case "wait-response":
      return ["ai", "wait"];
    case "expect":
    case "expect-set":
    case "expect-screen":
    case "identity-ignore":
      return ["ok"];
    case "assert-content":
    case "assert-layout":
    case "evaluate-semantic":
    case "evaluate-visual":
      return ["ai", "ok"];
    case "act":
      return ["ai", "tap"];
    case "inbox":
      return step.action === "open-link" ? ["tap"] : ["ai", "tap"];
    case "screenshot":
      return ["shot"];
    case "capture-surface":
      return ["swipe", "shot", "store"];
    case "tour":
      return ["tap", "shot"];
    case "module":
      return ["re", "store"];
    case "branch":
      return ["re", "ai"];
    case "repeat":
      return ["re", "wait"];
    case "script":
      return ["type", "store"];
    default:
      return unsupportedStep(step);
  }
}
