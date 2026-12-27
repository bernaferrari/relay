import type { RecipeStep } from "../recipe/recipes.js";

export function automaticEvidencePhases(
  step: RecipeStep,
  nextStep?: RecipeStep,
): readonly ("before" | "after")[] {
  switch (step.kind) {
    // These steps already produce their own evidence or only orchestrate
    // nested steps. Capturing two additional device states adds latency and
    // duplicate frames without improving diagnosis.
    case "sleep":
    case "screenshot":
    case "capture-surface":
    case "tour":
    case "logs":
    case "network":
    case "script":
    case "flow":
    case "repeat":
    case "branch":
      return [];
    case "module":
      // The following explicit capture owns the authored result. Do not take
      // a second set of settled frames for the same destination first.
      if (nextStep?.kind === "screenshot") return [];
      // A module executes nested recipe steps inside one outer TraceStep. The
      // nested runner updates the verified runtime observation, but it does
      // not append that observation to the outer Run's evidence channels.
      // Close the reusable Test boundary with one resulting state so a
      // checkpoint-only module can satisfy mandatory screenshot/UI-tree
      // evidence without duplicating every nested action.
      return ["after"];
    case "app":
      // A matrix's locale/open wrapper is followed by an explicit mapped
      // screen assertion and screenshot. Capturing both sides here duplicates
      // that evidence, costs two full tree+raster reads per world, and makes a
      // simple one-cold-start traversal look like repeated app restarts. Keep
      // the command attempt and its failure frame; mapped destinations remain
      // the canonical visual evidence.
      if (step.action === "open" || step.action === "set-locale") return [];
      return ["after"];
    case "device":
      // Keyboard dismissal is setup noise. The next mapped assertion captures
      // the settled application surface; failures still receive a frame.
      if (step.action === "keyboard-dismiss") return [];
      return ["after"];
    // Assertions need resulting state; interactions retain both sides.
    case "expect-screen":
      return step.id?.startsWith("relay-source-") || step.id?.endsWith(":warm") ? [] : ["after"];
    // Dest-end wait-for / expect already probed the tree. A settled after
    // raster on chrome that already matched is 4–16s of still-loop PNG
    // samples per step and can dominate recurring-device wall time.
    case "expect":
    case "expect-set":
    case "wait-for":
      return [];
    case "assert-content":
    case "assert-layout":
    case "extract":
    case "evaluate-semantic":
    case "evaluate-visual":
    case "wait-response":
    case "review":
      return ["after"];
    case "pause":
      return step.verificationPhone ? [] : ["after"];
    case "identity-ignore":
      return [];
    case "inbox":
      // Inbox steps fetch and enter a secret code. They never retain automatic
      // before/after pixels or trees as a side effect.
      return [];
    case "act":
      // Saved sign-in acts enter credentials. Even though nested concrete
      // steps do not capture their own automatic frames, the outer act must
      // not retain before/after pixels or trees as a side effect.
      if (step.auth?.type === "sign-in") return [];
      return ["before", "after"];
    default:
      return ["before", "after"];
  }
}

/** Failure evidence is normally always captured, even for steps whose settled
 * success phases are elided. Sign-in is the conservative exception: a failure
 * can occur with credentials present in fields, so no extra capture is taken. */
export function automaticFailureEvidenceAllowed(step: RecipeStep): boolean {
  return !(
    (step.kind === "pause" && step.verificationPhone) ||
    step.kind === "inbox" ||
    (step.kind === "act" && step.auth?.type === "sign-in")
  );
}
