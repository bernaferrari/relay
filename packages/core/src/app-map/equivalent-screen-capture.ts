import type { AuthoringObservation, ScreenIdentityObservation } from "@relay/protocol";
import { hasCurrentAuthoringSemantics } from "../authoring/authoring-observation-proof.js";
import { observeScreenIdentity } from "../screen/screen-identity.js";
import type { SnapshotNode } from "../device/device.js";
import type { AppMap, Screen } from "./model.js";

/** Reuse a unique, exact application structure when only input focus or system keyboard state changed. */
export function equivalentScreenCapture(
  map: AppMap,
  observation?: AuthoringObservation,
): Screen | undefined {
  if (!hasCurrentAuthoringSemantics(observation?.proof) || !observation?.nodes?.length)
    return undefined;
  const normalize = (nodes: readonly SnapshotNode[]) =>
    observeScreenIdentity(nodes.slice(0, 256).map(({ focused: _focused, ...node }) => node));
  const current = normalize(observation.nodes as SnapshotNode[]);
  // Shared app roots and sparse or unavailable trees cannot prove equivalence.
  if (current.nodes.length < 5) return undefined;
  const matches = Object.values(map.screens).filter((screen) =>
    screen.variantIds.some((id) => {
      const nodes = map.screenVariants[id]?.observation?.nodes;
      if (!nodes?.length) return false;
      const saved = normalize(nodes as SnapshotNode[]);
      return saved.nodes.length >= 5 && saved.fingerprint === current.fingerprint;
    }),
  );
  return matches.length === 1 ? matches[0] : undefined;
}

/** A small DOM update can leave the downsampled screenshot unchanged.
 * Do not replace the entrance controls with the result of a click. Limit
 * disambiguation to current semantics from the same browser profile. */
export function browserScreenForRecording(
  map: AppMap,
  matches: Screen[],
  profileId: string,
  current: ScreenIdentityObservation,
): Screen | undefined {
  const previous = matches.flatMap((screen) =>
    screen.variantIds
      .map((id) => map.screenVariants[id])
      .filter(
        (variant) => variant?.targetProfile.id === profileId && variant.observation?.nodes.length,
      ),
  );
  if (!previous.length) return matches.length === 1 ? matches[0] : undefined;
  const exact = Object.values(map.screenVariants).filter(
    (variant) =>
      variant.targetProfile.id === profileId &&
      variant.observation?.fingerprint === current.fingerprint,
  );
  if (exact.length) return exact.length === 1 ? map.screens[exact[0]!.screenId] : undefined;

  // Keyboard focus alone doesn't change the content of the screen.
  const withoutFocus = (state: ScreenIdentityObservation) =>
    observeScreenIdentity(state.nodes.map(({ focused: _focused, ...node }) => node)).fingerprint;
  const unfocused = withoutFocus(current);
  const same = previous.filter((variant) => withoutFocus(variant!.observation!) === unfocused);
  return same.length === 1 ? map.screens[same[0]!.screenId] : undefined;
}
