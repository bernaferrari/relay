import {
  investigateFailure,
  triageFailure,
  firstStepDifference,
  type RepeatOutcome,
} from "@relay/product/investigation";
import type { Verdict } from "./everyday-format.js";
import { buildFixHandoff, type FixHandoff } from "./fix-command.js";

function diagnosis(verdict: Verdict) {
  const step = verdict.steps.find((item) => item.status === "failed");
  return investigateFailure({
    status: verdict.status === "blocked" ? "blocked" : "failed",
    reason: verdict.reason || verdict.summary,
    ...(step ? { step } : {}),
  });
}

export function canReproduce(verdict: Verdict) {
  return (
    verdict.status === "failed" &&
    Boolean(verdict.runId) &&
    diagnosis(verdict).kind !== "authentication"
  );
}

function compare(first: Verdict, repeat: Verdict): RepeatOutcome {
  if (
    !repeat.runId ||
    first.runId === repeat.runId ||
    repeat.review?.pending ||
    (first.device ?? "") !== (repeat.device ?? "")
  )
    return "inconclusive";
  if (repeat.status === "passed") return "passed";
  if (repeat.status !== "failed") return "inconclusive";
  const signature = diagnosis(first).signature;
  if (!signature || !diagnosis(repeat).signature) return "inconclusive";
  const step = (verdict: Verdict) => verdict.steps.find((item) => item.status === "failed")?.id;
  return signature === diagnosis(repeat).signature && step(first) === step(repeat)
    ? "matched"
    : "changed";
}

export type CiInvestigation = Omit<ReturnType<typeof diagnosis>, "signature"> & {
  cases: {
    testId: string;
    runId: string;
    name: string;
    repeat?: { outcome: RepeatOutcome; verdict: Verdict };
    triage: ReturnType<typeof triageFailure> & {
      firstFailedStep?: number;
      firstDifference?: ReturnType<typeof firstStepDifference>;
    };
  }[];
  handoff?: FixHandoff;
};

export function investigateSuite(
  appMapId: string,
  results: readonly {
    testId: string;
    verdict: Verdict;
    repeat?: Verdict;
  }[],
): CiInvestigation[] {
  const groups = new Map<string, CiInvestigation>();
  for (const { verdict, testId, repeat } of results) {
    if (verdict.status !== "failed" && verdict.status !== "blocked") continue;
    const { signature, ...suggestion } = diagnosis(verdict);
    const key = JSON.stringify([verdict.device, signature ?? testId]);
    const item = groups.get(key) ?? { ...suggestion, cases: [] };
    if (!item.handoff && verdict.runId && verdict.steps.some((step) => step.status === "failed")) {
      item.handoff = buildFixHandoff({ verdict, test: { testId, appMapId } });
    }
    const outcome = repeat ? compare(verdict, repeat) : undefined;
    const failed = verdict.steps.findIndex((step) => step.status === "failed");
    item.cases.push({
      testId,
      runId: verdict.runId,
      name: verdict.title,
      triage: {
        ...triageFailure(suggestion.kind, outcome),
        ...(failed >= 0 ? { firstFailedStep: failed + 1 } : {}),
        ...(repeat && outcome !== "inconclusive"
          ? { firstDifference: firstStepDifference(verdict.steps, repeat.steps) }
          : {}),
      },
      ...(repeat && outcome ? { repeat: { outcome, verdict: repeat } } : {}),
    });
    groups.set(key, item);
  }
  return [...groups.values()].sort((a, b) => b.cases.length - a.cases.length);
}

const outcomeLabels: Record<RepeatOutcome, string> = {
  matched: "same failure",
  changed: "different failure",
  passed: "passed on repeat",
  inconclusive: "inconclusive",
};

export function formatInvestigations(groups: readonly CiInvestigation[]): string {
  if (!groups.length) return "";
  return [
    "",
    "Investigations",
    ...groups.map(({ label, action, cases }) => {
      const counts = Object.entries(outcomeLabels).flatMap(([outcome, text]) => {
        const count = cases.filter((entry) => entry.repeat?.outcome === outcome).length;
        return count ? [count + " " + text] : [];
      });
      const summary = counts.length ? " · " + counts.join(" · ") : "";
      // Don't present one run's hypothesis as the diagnosis of a mixed group.
      const shared = cases.every((c) => c.triage.signal === cases[0]?.triage.signal);
      const detail = cases.length === 1 ? cases[0]?.triage : undefined;
      const steps = [
        detail?.firstFailedStep ? "first failure at step " + detail.firstFailedStep : "",
        detail?.firstDifference
          ? "first difference at step " + detail.firstDifference.position
          : "",
      ].filter(Boolean);
      return (
        "- " +
        label +
        " · " +
        cases.length +
        (cases.length === 1 ? " test" : " tests") +
        summary +
        (steps.length ? " · " + steps.join(" · ") : "") +
        " — " +
        (shared ? (cases[0]?.triage.action ?? action) : action)
      );
    }),
    "",
  ].join("\n");
}
