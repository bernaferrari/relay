import type { RecipeStep } from "../recipes.js";

export type RecipePlatform = "android" | "ios" | "browser";

/** Compile/runtime blocker for a step that this platform cannot execute. */
export function recipeStepPlatformBlocker(
  step: RecipeStep,
  platform: RecipePlatform,
): string | undefined {
  if (
    (step.kind === "tap" || step.kind === "expect") &&
    step.browserExact &&
    platform !== "browser"
  )
    return "Exact browser steps require a browser target";
  if (step.kind === "settings" && step.setting === "mobile-data" && platform !== "android") {
    return "settings mobile-data is only supported on Android";
  }
  if (step.kind === "audio-record" && platform !== "browser")
    return "audio-record captures browser HTML media only; native output is unsupported";
  if (step.kind === "offline" && platform !== "browser") {
    return "offline is a browser step";
  }
  if (step.kind === "download" && platform !== "browser") {
    return "download requires a browser target; record a reviewed native file export instead";
  }
  if (step.kind === "upload" && platform === "ios") {
    return "upload on iOS requires a reviewed Files-app handoff; disable this step or record that path";
  }
  if (step.kind === "app" && step.action === "background" && platform === "browser") {
    return "app background is not supported on browser";
  }
  if (step.kind === "settings" && step.setting === "airplane" && platform === "ios") {
    return "airplane on iOS is a Settings handoff, not an in-app airplane control";
  }
  if (step.kind === "device" && (step.action === "lock" || step.action === "unlock")) {
    if (platform === "ios") return "lock-screen control is not supported by this iOS runner";
    if (platform === "browser") return "lock-screen control is not supported on browser";
  }
  if (step.kind === "hover" && platform !== "browser") {
    return "hover is a browser step; native platforms have no pointer hover";
  }
  if (step.kind === "select" && platform !== "browser") {
    return "select is a browser step for native HTML select elements";
  }
  if (step.kind === "press-key" && platform !== "browser") {
    return "press-key keyboard chords are only supported on browser targets";
  }
  if (step.kind === "drag" && platform !== "browser") {
    return "drag is a browser step; native drag-and-drop has no trusted path here";
  }
  if (step.kind === "upload-file" && platform !== "browser") {
    return "upload-file is a browser step for HTML file inputs; record a reviewed native file handoff instead";
  }
  if (step.kind === "switch-tab" && platform !== "browser") {
    return "switch-tab is a browser step; native platforms have no page tabs";
  }
  if (
    step.kind === "scroll" &&
    (step.direction === "left" || step.direction === "right") &&
    platform !== "browser"
  ) {
    return "horizontal scroll is only supported on browser targets";
  }
  return undefined;
}
