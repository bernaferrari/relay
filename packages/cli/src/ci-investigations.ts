import { investigateFailure } from "@relay/product/investigation";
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

type RepeatOutcome = "matched" | "changed" | "passed" | "inconclusive";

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
    item.cases.push({
      testId,
      runId: verdict.runId,
      name: verdict.title,
      ...(repeat ? { repeat: { outcome: compare(verdict, repeat), verdict: repeat } } : {}),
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
      return (
        "- " +
        label +
        " · " +
        cases.length +
        (cases.length === 1 ? " test" : " tests") +
        summary +
        " — " +
        action
      );
    }),
    "",
  ].join("\n");
}
