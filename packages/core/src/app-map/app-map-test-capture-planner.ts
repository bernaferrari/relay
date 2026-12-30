import type { AppMap, AppMapScenarioTest, RecipeStep } from "@relay/protocol";
import { scrollSurfaceDocumentOriginPlan } from "./app-map-scroll-surface-baseline.js";
import type { Recipe } from "../recipe/recipes.js";
import { AppMapTestCompileError } from "./app-map-test-compile-error.js";
import {
  DESTINATION_SURVEY_MAX_SCROLLS,
  fail,
  type AppMapTestCompileOptions,
} from "./app-map-test-compile-support.js";
/** Scheduling is shared across the whole graph, including nested sequences. */
export function createTestCapturePlanner(
  map: AppMap,
  test: AppMapScenarioTest,
  options: AppMapTestCompileOptions,
) {
  const scheduledLogicalSurfaces = new Set<string>();
  const scheduledScreenCaptures = new Set<string>();
  const scheduledDestinationSurveys = new Set<string>();
  const forceRecaptureSurfaceScreenIds = new Set(options.forceRecaptureSurfaceScreenIds ?? []);
  // An `every-screen` capture policy already promises a full survey of every
  // surface the Test reaches, so a run may force a fresh survey without an
  // explicit per-screen binding. Narrower policies still require one, because
  // the binding names the baseline that a forced recapture replaces.
  const captureCoversEveryScreen = test.capture?.mode === "every-screen";
  for (const screenId of forceRecaptureSurfaceScreenIds) {
    const binding = test.surfaceBindings?.find(
      (candidate) => candidate.screenId === screenId && candidate.captureMode === "full-surface",
    );
    if (!binding && !captureCoversEveryScreen) {
      throw new AppMapTestCompileError(
        "missing-reference",
        test.id,
        test.steps[0]?.id ?? test.id,
        `Test ${test.id} has no full-surface binding for ${screenId}`,
      );
    }
  }
  const captureScreen = (screenId: string): RecipeStep | undefined => {
    const capture = test.capture;
    const mode = capture?.mode;
    if (
      mode !== "every-screen" &&
      !(capture?.mode === "checkpoints" && capture.screenIds.includes(screenId))
    ) {
      return undefined;
    }
    // `every-screen` describes logical product states, not every traversal of
    // an edge that happens to pass through the state. The destination
    // expectation already retains its fresh raster/tree for the immediately
    // following screenshot step, so one attachment is sufficient until an
    // author explicitly adds a step-level capture.
    if (scheduledScreenCaptures.has(screenId)) return undefined;
    scheduledScreenCaptures.add(screenId);
    return {
      kind: "screenshot",
      caption: `screen:${map.screens[screenId]?.title ?? screenId}`,
    };
  };
  const captureLogicalSurface = (screenId: string): RecipeStep | undefined => {
    if (scheduledLogicalSurfaces.has(screenId)) return undefined;
    const binding = test.surfaceBindings?.find(
      (candidate) => candidate.screenId === screenId && candidate.captureMode === "full-surface",
    );
    if (!binding?.surfaceId || !binding.baselineCaptureId) return undefined;
    const variant = map.screenVariants[binding.variantId];
    const baseline = variant?.scrollSurfaces?.find(
      (surface) =>
        surface.id === binding.surfaceId && surface.captureId === binding.baselineCaptureId,
    );
    if (!baseline) {
      fail(
        "missing-reference",
        test,
        test.steps[0]!,
        `Test ${test.id} binds ${screenId} as full-surface but ${binding.surfaceId}/${binding.baselineCaptureId} is not on variant ${binding.variantId}`,
      );
    }
    const baselineCompletedAndRestored =
      baseline.status === "completed" &&
      baseline.reason === "end-of-content" &&
      baseline.restoredStartViewport &&
      Boolean(baseline.composite);
    const originPlan = baselineCompletedAndRestored
      ? scrollSurfaceDocumentOriginPlan({
          appMap: map,
          screenId,
          variantId: binding.variantId,
          surface: baseline,
          reviewedDocumentOrigins: options.reviewedDocumentOrigins,
        })
      : undefined;
    const documentOrigin = originPlan?.documentOrigin;
    const baselineTrust =
      baselineCompletedAndRestored && documentOrigin ? "trusted" : "recapture-required";
    const baselineTrustReason =
      baselineTrust === "trusted"
        ? undefined
        : baselineCompletedAndRestored
          ? "Baseline does not retain an independently proven frozen first viewport, so exact inverse restoration is required."
          : `Baseline capture is ${baseline.status}/${baseline.reason}${baseline.restoredStartViewport ? "" : " and its starting viewport was not restored"}.`;
    scheduledLogicalSurfaces.add(screenId);
    return {
      kind: "capture-surface",
      screenId,
      screenTitle: map.screens[screenId]?.title ?? screenId,
      variantId: binding.variantId,
      surfaceId: binding.surfaceId,
      baselineCaptureId: binding.baselineCaptureId,
      reason: binding.reason,
      maxScrolls: Math.max(1, Math.min(12, baseline.viewports.length + 1)),
      baselineTrust,
      ...(baselineTrustReason ? { baselineTrustReason } : {}),
      ...(documentOrigin ? { documentOrigin: structuredClone(documentOrigin) } : {}),
      ...(originPlan?.documentOriginProof
        ? { documentOriginProof: originPlan.documentOriginProof }
        : {}),
      ...(originPlan?.reviewedDocumentOrigin
        ? { reviewedDocumentOrigin: originPlan.reviewedDocumentOrigin }
        : {}),
      ...(forceRecaptureSurfaceScreenIds.has(screenId) ? { forceRecapture: true } : {}),
      baseline: {
        ...(baseline.composite
          ? {
              compositeWidth: baseline.composite.width,
              compositeHeight: baseline.composite.height,
            }
          : {}),
        semanticNodeCount: baseline.mergedTree.nodeCount,
      },
    };
  };
  // DX 2026-08-22 (Data Controls locale QA): a Test that lands on a screen
  // the map itself declares full-surface must not make the operator
  // rediscover a destination survey with a bespoke script. The landing
  // expectation owns one bounded evidence survey, so hidden copy reaches the
  // run frames automatically. Evidence-policy gated: `every-screen` already
  // promised a full survey of every surface the Test reaches, and a
  // step-level capture is an explicit author request — no other mode gets
  // surprise scrolls on a failures-only run.
  const fullSurfaceVariantScreenIds = new Set(
    Object.values(map.screenVariants)
      .filter((variant) => variant.scrollCapturePolicy?.captureMode === "full-surface")
      .map((variant) => variant.screenId),
  );
  const captureDestinationSurvey = (
    screenId: string,
    stepCapture: boolean,
  ):
    | NonNullable<Extract<RecipeStep, { kind: "expect-screen" }>["destinationSurvey"]>
    | undefined => {
    if (!captureCoversEveryScreen && stepCapture !== true) return undefined;
    if (!fullSurfaceVariantScreenIds.has(screenId)) return undefined;
    // A bound full-surface comparison already surveys this destination and
    // owns its frames; never scroll the same screen twice in one landing.
    const bound = test.surfaceBindings?.some(
      (candidate) =>
        candidate.screenId === screenId &&
        candidate.captureMode === "full-surface" &&
        Boolean(candidate.surfaceId && candidate.baselineCaptureId),
    );
    if (bound) return undefined;
    if (scheduledDestinationSurveys.has(screenId)) return undefined;
    scheduledDestinationSurveys.add(screenId);
    return { maxScrolls: DESTINATION_SURVEY_MAX_SCROLLS };
  };

  return function decorateRecipe(
    recipe: Recipe,
    terminalConnectionId: string | undefined,
    stepCapture: boolean,
  ): Recipe {
    return {
      ...recipe,
      steps: recipe.steps.flatMap((recipeStep) => {
        if (recipeStep.kind !== "expect-screen") return [recipeStep];
        const boundedExpectation = recipeStep.recovery
          ? {
              ...recipeStep,
              recovery: { ...recipeStep.recovery, maxAttempts: 1 },
            }
          : recipeStep;
        const sourceExpectation =
          recipeStep.id?.startsWith("relay-source-") === true ||
          recipeStep.id?.endsWith(":warm") === true ||
          recipeStep.recovery !== undefined;
        // Source assertions guide navigation; they are not product
        // evidence. Destination assertions remain mandatory and own
        // the reviewable frame for every visited target.
        const isTerminalDestination =
          terminalConnectionId !== undefined &&
          recipeStep.id === `relay-destination-${terminalConnectionId}`;
        const isLiveEntry = recipeStep.id?.endsWith("-live-entry") === true;
        const capture =
          isLiveEntry || (isTerminalDestination && !sourceExpectation)
            ? captureScreen(recipeStep.screenId)
            : undefined;
        const surveyDestination = terminalConnectionId && (isTerminalDestination || isLiveEntry);
        const logicalSurface = surveyDestination
          ? captureLogicalSurface(recipeStep.screenId)
          : undefined;
        const destinationSurvey = surveyDestination
          ? captureDestinationSurvey(recipeStep.screenId, stepCapture)
          : undefined;
        return [
          destinationSurvey ? { ...boundedExpectation, destinationSurvey } : boundedExpectation,
          ...(capture ? [capture] : []),
          ...(logicalSurface ? [logicalSurface] : []),
        ];
      }),
    };
  };
}
