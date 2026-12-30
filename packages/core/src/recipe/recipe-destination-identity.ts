import { type SnapshotNode } from "../device/device.js";
import type { RecipeStepContext } from "./recipe-runner-context.js";
import { markNavigationUnknown, recipeScreenIdentityOptions } from "./recipe-runner-context.js";
import {
  expectedScreenFingerprints,
  handoffShellIdentityMatch,
  reobserveScreenIdentities,
  resilientScreenIdentityMatch,
} from "./recipe-runner-support.js";
import { screenIdentityMatches } from "./recipe-target-match.js";
import { foregroundApplicationBundle } from "./recipe-runner-tour-matching.js";
import type { RecipeStep } from "./recipes.js";
import { runIdentityIgnoreStep } from "./recipe-runner-qa-steps.js";
import { compareScreenIdentity, observeScreenIdentity } from "../screen/screen-identity.js";
import { parseAppMapTestExecutionIntentArtifact } from "../app-map/app-map-test-execution-intent.js";
import {
  frozenScreenIdentityObservations,
  matchesRecordedUnmaskedScreen,
} from "./recipe-screen-frozen-identity.js";
import { browserCheckRegionMismatch } from "./recipe-screen-mismatch.js";
import { nativeWorkspaceIdentityNodes } from "../screen/screen-identity-native-workspace.js";
import { nativePendingModelSelection } from "./recipe-native-model-entry.js";
import {
  getRecipeAndroidLocalization,
  localizeExpectedObservation,
  localizedScreenIdentityMatches,
} from "./recipe-localization.js";
import { expectScreenIdentityScope } from "./recipe-runner-screen-review.js";

type ScreenStep = Extract<RecipeStep, { kind: "expect-screen" }>;
type IdentityPlan = Awaited<ReturnType<typeof prepareScreenIdentity>>;

/** Freeze the expected fingerprints and observations once for the entire wait. */
export async function prepareScreenIdentity(step: ScreenStep, ctx: RecipeStepContext) {
  if (ctx.runtime) {
    for (const region of step.ignoreRegions ?? []) {
      runIdentityIgnoreStep(
        {
          kind: "identity-ignore",
          region: { x: region.x, y: region.y, width: region.width, height: region.height },
          ...(region.name ? { name: region.name } : {}),
          ...(step.id ? { id: step.id } : {}),
        },
        ctx,
        {
          screenId: step.screenId,
          ...(step.id ? { stepId: step.id, checkpointId: step.id } : {}),
        },
      );
    }
  }
  const priorObservation = ctx.runtime?.observation;
  if (ctx.runtime) {
    ctx.runtime.observation = undefined;
    markNavigationUnknown(ctx, `Verifying destination ${step.screenTitle}.`);
  }
  const identityOptions = recipeScreenIdentityOptions(
    ctx,
    step.ignoreRegions,
    expectScreenIdentityScope(ctx, step),
  );
  const intent = identityOptions.policy?.nativeImagineWorkspace
    ? ctx.job?.artifacts.map(parseAppMapTestExecutionIntentArtifact).find(Boolean)
    : undefined;
  const scopedIdentityOptions = {
    ...identityOptions,
    ...(intent && nativePendingModelSelection(intent.plan, step)
      ? { nativeImaginePendingModel: true }
      : {}),
  };
  const expected = expectedScreenFingerprints(step, scopedIdentityOptions);
  const unmaskedExpected = new Set([
    step.fingerprint,
    ...(step.aliases ?? []),
    ...(step.observations ?? []).map((observation) => observation.fingerprint),
  ]);
  const hostedObservations = reobserveScreenIdentities(step.observations, scopedIdentityOptions);
  let frozenNativeWorkspace = false;
  if (intent) {
    const frozen = await frozenScreenIdentityObservations(intent.plan, step, scopedIdentityOptions);
    frozenNativeWorkspace = frozen.length > 0;
    for (const observation of frozen) expected.add(observation.fingerprint);
    hostedObservations.push(...frozen);
  }
  const compareObservations = hostedObservations.length
    ? hostedObservations
    : (step.observations ?? []);

  return {
    priorObservation,
    scopedIdentityOptions,
    expected,
    unmaskedExpected,
    compareObservations,
    frozenNativeWorkspace,
  };
}

export async function compareDestination(
  step: ScreenStep,
  ctx: RecipeStepContext,
  nodes: SnapshotNode[],
  plan: IdentityPlan,
  getLocalization = getRecipeAndroidLocalization,
) {
  const {
    scopedIdentityOptions,
    expected,
    unmaskedExpected,
    compareObservations,
    frozenNativeWorkspace,
  } = plan;
  const observed = observeScreenIdentity(nodes, scopedIdentityOptions);
  // Similarity ignores selected state. Imagine must prove exact retained
  // chrome/composer state, including the selected Speed or Quality model.
  const exactNativeWorkspace =
    frozenNativeWorkspace ||
    nativeWorkspaceIdentityNodes(nodes, scopedIdentityOptions.policy) !== nodes;
  // A geometric mask cannot be reapplied to compact taught observations:
  // their rectangles are intentionally absent. Exact full semantic proof
  // remains valid when its fingerprint was explicitly retained by the Test.
  // Qualified Imagine workspaces keep their stricter selected-model policy.
  const exactUnmaskedMatch = matchesRecordedUnmaskedScreen(
    nodes,
    scopedIdentityOptions,
    unmaskedExpected,
    exactNativeWorkspace,
  );
  const semanticMatch =
    !exactNativeWorkspace &&
    compareObservations.some(
      (observation) => compareScreenIdentity(observed, observation).decision === "match",
    );
  const resilientMatch =
    !exactNativeWorkspace &&
    resilientScreenIdentityMatch(observed, compareObservations, ctx.job, {
      screenTitle: step.screenTitle,
    });
  const handoffShellMatch =
    !exactNativeWorkspace &&
    Boolean(step.expectedApp) &&
    foregroundApplicationBundle(nodes) === step.expectedApp &&
    handoffShellIdentityMatch(observed, compareObservations);
  let localizedSemanticMatch = false;
  let hasLocalizedExpectation = false;
  // The translated expectation retains the taught app's resource ownership.
  // expectedApp is only populated for handoffs, so ordinary in-app screens
  // must derive ownership from their retained resource identifiers.
  if (
    !exactNativeWorkspace &&
    !exactUnmaskedMatch &&
    !screenIdentityMatches(expected, observed.fingerprint) &&
    (!step.expectedApp || foregroundApplicationBundle(nodes) === step.expectedApp)
  ) {
    const localization = await getLocalization(ctx, nodes);
    if (localization && (!step.expectedApp || localization.packageName === step.expectedApp)) {
      // Freeze the observed app locale into the run evidence. Matrix inputs
      // can omit it when the platform locale was selected outside Relay.
      if (ctx.job) ctx.job.resolvedInputs.app_locale = localization.locale;
      localizedSemanticMatch = (step.observations ?? []).some((observation) => {
        const localized = localizeExpectedObservation(observation, localization, observed);
        if (localized) hasLocalizedExpectation = true;
        return (
          localized !== undefined &&
          (compareScreenIdentity(observed, localized).decision === "match" ||
            localizedScreenIdentityMatches(observed, localized, observation, localization))
        );
      });
      if (localizedSemanticMatch)
        ctx.log(`screen: verified ${step.screenTitle} using ${localization.locale} app resources`);
    }
  }

  const regionMismatch = browserCheckRegionMismatch(ctx, step, nodes);
  const matched =
    screenIdentityMatches(expected, observed.fingerprint) ||
    exactUnmaskedMatch ||
    localizedSemanticMatch ||
    (!hasLocalizedExpectation && (semanticMatch || resilientMatch || handoffShellMatch));
  return { matched, fingerprint: observed.fingerprint, exactNativeWorkspace, regionMismatch };
}
