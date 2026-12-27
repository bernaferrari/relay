import {
  localBrowserStepForIntent,
  type AppMapScenarioTest,
  type AppMapScenarioTestStep,
  type RecipeStep,
} from "@relay/protocol";
import { inboxStepForIntent, signInAuthForIntent } from "../sign-in/auth-step-intents.js";
import { cacheableSavedSteps } from "./act-cache-steps.js";
import { fail, type AppMapTestCompileOptions } from "./app-map-test-compile-support.js";

/** Local commands never enter the model or saved-path machinery, even if
 * someone edits an existing Test to have an invalid or unavailable target. */
export function compileTextStep(
  test: AppMapScenarioTest,
  step: AppMapScenarioTestStep,
  profile: AppMapTestCompileOptions["runtimeTargetProfile"],
  selectedPlatform?: string,
): RecipeStep {
  if (
    step.binding.status !== "unresolved" ||
    (step.kind !== "instruction" && step.kind !== "validation")
  )
    fail("unresolved-step", test, step, "Expected an action or a check.");
  if (step.binding.localBrowser) {
    if (
      !test.startUrl ||
      (profile && profile.platform !== "browser") ||
      (selectedPlatform && selectedPlatform !== "browser")
    )
      fail("unsupported-platform", test, step, "Local browser steps need a website and a browser.");
    const command = localBrowserStepForIntent(step.kind, step.intent);
    if (!command)
      fail("unresolved-step", test, step, "Correct the local browser step before running it.");
    return command;
  }
  const savedSteps = cacheableSavedSteps(
    step.binding.cache,
    profile,
    step.kind === "validation" ? "check" : "action",
  );
  const cached = savedSteps ? { cached: structuredClone(savedSteps) } : {};
  if (step.kind === "validation")
    return { kind: "evaluate-visual", criteria: [step.intent], ...cached };
  const inbox = inboxStepForIntent(step.intent);
  if (inbox) return { kind: "inbox", action: inbox.action };
  const auth = signInAuthForIntent(step.intent);
  return { kind: "act", intent: step.intent, ...(auth ? { auth } : {}), ...cached };
}
