import { isDeepStrictEqual as equal } from "node:util";
import type {
  AppMap,
  AppMapCompiledTest,
  ConnectionNavigationTarget,
  StepTarget,
} from "@relay/protocol";
import type { WorkflowSnapshot } from "@relay/workflows";
import { CliError, ExitCode } from "./errors.js";
import type { Verdict } from "./everyday-format.js";
import type { EverydayInvoke } from "./everyday-names.js";
import { settledRunId } from "./outcome-runner.js";

type Lineage = {
  proposalId: string;
  appMapId: string;
  baseRevision: number;
  approvedRevision: number;
  testId: string;
  connectionId: string;
  sourceRunIds: string[];
  sourceCheckIds: string[];
};

export type RepairVerification = Lineage & {
  runId?: string;
  status: "verified" | "failed" | "incomplete";
  reason: string;
};

function requireProof(valid: unknown, reason: string): asserts valid {
  if (!valid) throw new CliError(reason, ExitCode.blocked);
}

function matchesSelector(target: ConnectionNavigationTarget, selector?: StepTarget) {
  if (!selector) return false;
  if (target.kind === "identifier") return target.identifier === selector.identifier;
  if (target.kind === "accessibility")
    return target.label === (selector.label ?? selector.text) && target.role === selector.role;
  return equal(selector.point?.relativeTo, {
    target: target.anchor,
    xRatio: target.xRatio,
    yRatio: target.yRatio,
  });
}

type Artifact = {
  kind: string;
  capturedAt: number;
  data?: {
    id?: string;
    status?: string;
    startedAt?: number;
    finishedAt?: number;
    connectionId?: string;
    currentSelector?: StepTarget;
    target?: StepTarget;
  };
};

function duringCheck(item: Artifact, result: Artifact["data"]) {
  return (
    result?.startedAt !== undefined &&
    result.finishedAt !== undefined &&
    item.capturedAt >= result.startedAt &&
    item.capturedAt <= result.finishedAt
  );
}

/** Compare the executable graphs. Only compiler-owned recipe references
 * carry the map revision. Never rewrite assertion text or expected values. */
function graph(
  plan: AppMapCompiledTest,
  connectionId: string,
  alternatives: readonly ConnectionNavigationTarget[],
) {
  const id = (value: string) =>
    value.replace(new RegExp(":r" + plan.appMapRevision + "(?=:|$)", "u"), ":revision");
  let found = false;
  const recipes = Object.values(plan.recipes).map((recipe) => ({
    ...recipe,
    id: id(recipe.id),
    steps: recipe.steps.map((step) => {
      if (step.kind !== "tap" || step.navigationContract?.connectionId !== connectionId)
        return step;
      const { target, fallbackTargets = [], ...contract } = step;
      const selectors = [target, ...fallbackTargets];
      requireProof(
        selectors.length === alternatives.length &&
          alternatives.every((item, index) => matchesSelector(item, selectors[index])),
        "The frozen navigation target does not match the reviewed selector.",
      );
      found = true;
      return contract;
    }),
  }));
  requireProof(found, "The frozen Test does not use the repaired navigation target.");
  recipes.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return JSON.parse(
    JSON.stringify({ root: id(plan.rootRecipeId), recipes }, (key, value) =>
      /recipeId$/iu.test(key) && typeof value === "string" && Object.hasOwn(plan.recipes, value)
        ? id(value)
        : value,
    ),
  ) as unknown;
}

async function readEvidence(
  invoke: EverydayInvoke,
  runId: string,
  lineage: Lineage,
  revision: number,
) {
  const { run } = (await invoke("run.get", { runId })) as {
    run: { id: string; outcome?: string; artifacts: Artifact[] };
  };
  const plans = run?.artifacts?.filter((item) => item.kind === "app-map-test-plan");
  const plan = plans?.[0]?.data as AppMapCompiledTest | undefined;
  requireProof(
    run?.id === runId &&
      plans?.length === 1 &&
      plan?.appMapId === lineage.appMapId &&
      plan.appMapRevision === revision &&
      plan.test?.id === lineage.testId &&
      plan.recipes?.[plan.rootRecipeId] &&
      !plan.omittedSteps?.length,
    "Missing, incomplete or mismatched frozen Test plan for run " + runId,
  );
  const checks = Object.values(plan.recipes).flatMap((recipe) =>
    recipe.steps.flatMap((step) => step.check ?? []),
  );
  // Match the repair service's last result for each check. A deferred
  // outcome may precede the terminal failure in the same artifact list.
  const newest = [...run.artifacts].reverse();
  const results = newest
    .filter((item) => item.kind === "campaign-check-result")
    .map((item) => item.data);
  const substitutions = newest.filter(
    (item) =>
      item.kind === "navigation-repair-proposal" &&
      item.data?.connectionId === lineage.connectionId,
  );
  const taps = run.artifacts.filter((item) => item.kind === "target-resolution");
  return { plan, checks, results, substitutions, taps, outcome: run.outcome };
}

/** Review and approval happen outside this command. Resolve only stable
 * identities from the approved proposal, never Test names from user input. */
export async function prepareRepairVerification(
  invoke: EverydayInvoke,
  app: AppMap,
  proposalId: string,
) {
  const proposal = app.proposals?.[proposalId];
  const repair = proposal?.repair;
  requireProof(
    proposal?.id === proposalId &&
      proposal.appMapId === app.id &&
      proposal.organizationId === app.organizationId &&
      proposal.projectId === app.projectId &&
      proposal.status === "approved" &&
      proposal.decision?.actorId &&
      repair?.kind === "retarget" &&
      !repair.reverted,
    "Choose an approved, unreverted selector repair for this App.",
  );
  requireProof(
    repair.approvedRevision === app.revision && proposal.baseRevision < app.revision,
    "The approved revision is no longer current. Collect fresh failure evidence before verifying a repair.",
  );
  const change = proposal.changes[0];
  const inverse = repair.inverseChanges[0];
  requireProof(
    proposal.changes.length === 1 &&
      repair.inverseChanges.length === 1 &&
      change?.kind === "connection.update" &&
      inverse?.kind === "connection.update" &&
      change.connectionId === inverse.connectionId &&
      Object.keys(change.patch).length === 1 &&
      Object.keys(inverse.patch).length === 1,
    "Verification requires a selector-only repair.",
  );
  const before = inverse.patch.navigation;
  const after = change.patch.navigation;
  const primary = after?.targetAlternatives[0];
  const old = before?.targetAlternatives[0];
  requireProof(
    old &&
      primary &&
      !equal(primary, old) &&
      equal(after, {
        ...before,
        targetAlternatives: [
          primary,
          ...before.targetAlternatives.filter((item) => !equal(item, primary)),
        ],
      }) &&
      equal(app.connections[change.connectionId]?.navigation, after),
    "The repair must retain the original destination and fallback controls.",
  );
  const test = app.tests[repair.testId];
  const { sourceRunIds, sourceCheckIds, repairTargetIds } = repair;
  requireProof(
    test?.id === repair.testId &&
      test.kind === "scenario" &&
      sourceRunIds.length &&
      sourceCheckIds.length &&
      repairTargetIds.length,
    "The original Test or repair lineage is missing.",
  );
  requireProof(
    test.updatedAt <= proposal.createdAt,
    "The saved Test changed after the repair was proposed. Collect fresh failure evidence.",
  );
  const lineage: Lineage = {
    proposalId,
    appMapId: app.id,
    baseRevision: proposal.baseRevision,
    approvedRevision: app.revision,
    testId: test.id,
    connectionId: change.connectionId,
    sourceRunIds,
    sourceCheckIds,
  };
  const seen = new Set<string>();
  const targets = new Set<string>();
  let original: unknown;
  for (const runId of sourceRunIds) {
    const ids = sourceCheckIds.filter((checkId) => repairTargetIds.includes(runId + ":" + checkId));
    const { plan, checks, results, substitutions } = await readEvidence(
      invoke,
      runId,
      lineage,
      lineage.baseRevision,
    );
    requireProof(ids.length, "The proposal references an unrelated source run.");
    for (const checkId of ids) {
      const matching = checks.filter((check) => check.id === checkId);
      const failed = results.find(
        (result) =>
          result?.id === checkId && (result.status === "failed" || result.status === "blocked"),
      );
      requireProof(
        matching.length === 1 &&
          matching[0]?.transitionDependencies?.at(-1)?.connectionId === change.connectionId &&
          failed,
        "The original failure is missing or belongs to another transition.",
      );
      const observed = substitutions.find((item) => duringCheck(item, failed));
      requireProof(
        matchesSelector(primary, observed?.data?.currentSelector),
        "The failed check did not record the approved replacement.",
      );
      seen.add(checkId);
      targets.add(runId + ":" + checkId);
    }
    const contract = graph(plan, change.connectionId, before.targetAlternatives);
    requireProof(
      !original || equal(original, contract),
      "The source runs have different Test plans.",
    );
    original = contract;
  }
  requireProof(
    seen.size === sourceCheckIds.length && targets.size === repairTargetIds.length,
    "The reviewed selector has inconsistent failure lineage.",
  );
  return { lineage, test, primary, alternatives: after.targetAlternatives, original };
}

export async function verifyRepairRun(
  invoke: EverydayInvoke,
  context: Awaited<ReturnType<typeof prepareRepairVerification>>,
  snapshot?: WorkflowSnapshot,
  verdict?: Verdict,
): Promise<RepairVerification> {
  const { lineage, original, primary, test } = context;
  const runId = snapshot && settledRunId(snapshot);
  const report = { ...lineage, ...(runId ? { runId } : {}) };
  try {
    const frozen = snapshot?.kind === "run-test" ? snapshot.frozen : undefined;
    requireProof(
      runId &&
        verdict?.runId === runId &&
        !lineage.sourceRunIds.includes(runId) &&
        frozen?.appMapId === lineage.appMapId &&
        frozen.appMapRevision === lineage.approvedRevision &&
        frozen.testId === lineage.testId,
      "No fresh run of the original Test on the approved revision was confirmed.",
    );
    if (verdict.status === "failed")
      return { ...report, status: "failed", reason: "The original Test failed again." };
    requireProof(
      snapshot?.phase === "succeeded" && verdict.status === "passed",
      "The original Test did not finish successfully.",
    );
    requireProof(!verdict.review?.pending, "Screenshots are awaiting review.");
    const { plan, checks, results, substitutions, taps, outcome } = await readEvidence(
      invoke,
      runId,
      lineage,
      lineage.approvedRevision,
    );
    requireProof(
      outcome === "passed" && !substitutions.length,
      "The run did not pass with the approved selector.",
    );
    requireProof(
      equal(original, graph(plan, lineage.connectionId, context.alternatives)),
      "The frozen Test changed beyond the approved selector.",
    );
    requireProof(
      checks.length &&
        checks.every((check) =>
          results.some((item) => item?.id === check.id && item.status === "passed"),
        ) &&
        results.every((item) => item?.status === "passed") &&
        verdict.steps.every((step) => step.status === "passed") &&
        test.steps.every((step) => verdict.steps.some((item) => step.id === item.id)),
      "Some original checks have no passing evidence.",
    );
    for (const id of lineage.sourceCheckIds) {
      const result = results.find((item) => item?.id === id);
      requireProof(
        taps.some(
          (item) => duringCheck(item, result) && matchesSelector(primary, item.data?.target),
        ),
        "Relay could not confirm that the approved control was used during the original check.",
      );
    }
    return {
      ...report,
      status: "verified",
      reason: "The original Test and all its checks passed.",
    };
  } catch (error) {
    return {
      ...report,
      status: "incomplete",
      reason:
        error instanceof CliError ? error.message : "Unable to confirm the frozen run evidence.",
    };
  }
}

export function formatRepairVerification(result?: RepairVerification) {
  return result
    ? "\nRepair " +
        result.proposalId +
        " · revision " +
        result.approvedRevision +
        " · " +
        result.status +
        ". " +
        result.reason +
        "\n"
    : "";
}
