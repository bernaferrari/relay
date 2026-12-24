import type { ImportableRun } from "./import-run.js";
import type { ImportedArtifact } from "./artifacts.js";
import type { CaptureObligation } from "./import-spec.js";

type ResolvedCapture = CaptureObligation & {
  state: "missing" | "ambiguous" | "available";
  artifactIds: string[];
  resultId?: string;
  ownerId?: string;
  ownerKind?: "result" | "serial-group";
  attemptId?: string;
  stepId?: string;
};

export function resolveCaptureObligations(
  run: Pick<ImportableRun, "report">,
  artifacts: readonly ImportedArtifact[],
  obligations?: readonly CaptureObligation[],
) {
  const resolved = obligations?.map<ResolvedCapture>((obligation) => {
    const results = run.report.run.results.filter(
      (result) =>
        result.testId === obligation.testId &&
        result.targetId === obligation.targetId &&
        result.selected &&
        (obligation.agent === undefined || result.agent === obligation.agent) &&
        (obligation.repeat === undefined || result.repeat === obligation.repeat),
    );
    if (results.length !== 1)
      return {
        ...obligation,
        state: results.length ? "ambiguous" : "missing",
        artifactIds: [],
      };
    const result = results[0]!;
    // Serial members keep their own step IDs, but the group owns the artifacts.
    const group = result.serialGroupId
      ? run.report.run.serialGroups.find(
          (entry) =>
            entry.id === result.serialGroupId &&
            entry.targetId === result.targetId &&
            entry.agent === result.agent &&
            entry.repeat === result.repeat,
        )
      : undefined;
    const groupAttempt = group?.attempts.at(-1);
    const ordinary = result.serialGroupId ? undefined : result.attempts.at(-1);
    const attempt = groupAttempt ?? ordinary;
    const ownerId = result.serialGroupId ?? result.id;
    const ownerKind = result.serialGroupId ? "serial-group" : "result";
    const steps = groupAttempt
      ? groupAttempt.members.find((member) => member.testId === result.testId)?.steps
      : ordinary?.steps;
    const candidates =
      steps?.filter(
        (step) => step.api === "app.screenshot" && step.label === obligation.stepLabel,
      ) ?? [];
    if (obligation.occurrence === undefined && candidates.length > 1)
      return {
        ...obligation,
        resultId: result.id,
        ownerId,
        ownerKind,
        attemptId: attempt?.id,
        state: "ambiguous",
        artifactIds: [],
      };
    const step = candidates[(obligation.occurrence ?? 1) - 1];
    const matches = step
      ? artifacts.filter(
          (item) =>
            item.ownerKind === ownerKind &&
            item.ownerId === ownerId &&
            item.attemptId === attempt?.id &&
            item.source.kind === "screenshot" &&
            item.source.producer.kind === "step" &&
            item.source.producer.stepId === step.id,
        )
      : [];
    return {
      ...obligation,
      state: matches.some((item) => item.state === "available") ? "available" : "missing",
      resultId: result.id,
      ownerId,
      ownerKind,
      attemptId: attempt?.id,
      ...(step ? { stepId: step.id } : {}),
      artifactIds: matches.map((item) => item.source.id),
    };
  });
  const identities = new Map<string, number>();
  for (const item of resolved ?? []) {
    if (!item.stepId) continue;
    const key = JSON.stringify([item.resultId, item.attemptId, item.stepId]);
    identities.set(key, (identities.get(key) ?? 0) + 1);
  }
  return resolved?.map<ResolvedCapture>((item) => {
    if (!item.stepId) return item;
    const key = JSON.stringify([item.resultId, item.attemptId, item.stepId]);
    return (identities.get(key) ?? 0) > 1 ? { ...item, state: "ambiguous", artifactIds: [] } : item;
  });
}
