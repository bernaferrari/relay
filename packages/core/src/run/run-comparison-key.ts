import { createHash } from "node:crypto";
import { parseAppMapTestExecutionIntentArtifact } from "../app-map/app-map-test-execution-intent.js";
import { parseAppMapCombineCellExecutionIntentArtifact } from "../app-map/app-map-combine-cell-intent.js";

type ComparableRun = {
  inputDigest?: unknown;
  artifacts?: unknown;
  targetProfile?: unknown;
  appVersion?: unknown;
  sourceRevision?: unknown;
};

export function runTargetProfileId(run: ComparableRun): string | undefined {
  const profile = run.targetProfile;
  if (profile && typeof profile === "object" && "id" in profile && typeof profile.id === "string")
    return profile.id || undefined;
}

/** List-safe equality only. The persisted input digest binds the actual
 * recipe, target, lane, browser case and resolved variables. The validated intent
 * additionally binds the authored revision and startup policy. Never send
 * either input material or the original input digest to the list client. */
export function runComparisonKey(run: ComparableRun) {
  if (typeof run.inputDigest !== "string" || !/^[a-f0-9]{64}$/u.test(run.inputDigest)) return;
  if (!Array.isArray(run.artifacts)) return;
  const intents = run.artifacts.filter(
    (item) =>
      item?.kind === "app-map-test-execution-intent" ||
      item?.kind === "app-map-combine-cell-execution-intent",
  );
  if (intents.length !== 1) return;
  const artifact = intents[0];
  const cell = parseAppMapCombineCellExecutionIntentArtifact(artifact);
  const intent = cell?.child ?? parseAppMapTestExecutionIntentArtifact(artifact);
  if (!intent) return;
  const revision = run.sourceRevision;
  const artifactDigest =
    revision && typeof revision === "object" && "artifactDigest" in revision
      ? revision.artifactDigest
      : undefined;
  return createHash("sha256")
    .update(
      JSON.stringify([
        "run-comparison-v2",
        intent.sourcePlan.digest,
        intent.sourcePlan.recipeGraphDigest,
        intent.sourcePlan.appMapRevision,
        cell?.digest,
        runTargetProfileId(run),
        run.appVersion,
        artifactDigest,
        run.inputDigest,
      ]),
    )
    .digest("hex");
}
