import type {
  StepTarget,
  CampaignRepairTarget,
  CampaignRepairTargetSummary,
} from "@relay/protocol";
import { shellWord, type EverydayInvoke } from "./everyday-names.js";
import type { CiInvestigation } from "./ci-investigations.js";

type Proposal = {
  runId: string;
  checkId: string;
  proposalId?: string;
  status: "proposed" | "unavailable" | "deferred";
};

export type RepairReport = {
  status: "complete" | "incomplete";
  proposals: Proposal[];
  searchWindow: number;
};

/** Use only the server-recorded successful replacement. A suggested edit is
 * never accepted here, cannot change assertions, and cannot clear a failure. */
export async function proposeCiRepairs(
  invoke: EverydayInvoke,
  app: { id: string; revision: number },
  groups: readonly CiInvestigation[],
  signal: AbortSignal,
): Promise<RepairReport> {
  const eligible = new Map(
    groups.flatMap((group) =>
      group.cases
        .filter((item) => item.runId && (!item.repeat || item.repeat.outcome === "matched"))
        .map((item) => [item.runId, item.testId] as const),
    ),
  );
  const report: RepairReport = { status: "complete", proposals: [], searchWindow: 500 };
  if (!eligible.size) return report;
  if (signal.aborted) return { ...report, status: "incomplete" };
  try {
    const { repairs } = (await invoke("run.repair.list", { limit: 500 })) as {
      repairs: CampaignRepairTargetSummary[];
    };
    if (repairs.length >= 500) report.status = "incomplete";
    const attempted = new Set<string>();
    const candidates = new Map<
      string,
      { selector: StepTarget; targets: { runId: string; checkId: string }[] }
    >();
    for (const { source } of repairs) {
      if (signal.aborted) return { ...report, status: "incomplete" };
      const { runId, checkId } = source;
      if (
        !eligible.has(runId) ||
        !source.testId ||
        eligible.get(runId) !== source.testId ||
        source.appMapId !== app.id ||
        source.appMapRevision !== app.revision
      )
        continue;
      const key = JSON.stringify([runId, checkId]);
      if (attempted.has(key)) continue;
      attempted.add(key);
      try {
        const { repair } = (await invoke("run.repair.get", { runId, checkId })) as {
          repair: CampaignRepairTarget;
        };
        const navigation = repair.observed.navigationRepair;
        if (
          !navigation ||
          !repair.actions.some((action) => action.available && action.kind === "retarget-proposal")
        )
          continue;
        if (
          repair.source.runId !== runId ||
          repair.source.checkId !== checkId ||
          repair.source.appMapId !== app.id ||
          repair.source.appMapRevision !== app.revision ||
          repair.source.testId !== source.testId ||
          repair.expected.transitionId !== navigation.connectionId
        )
          continue;
        if (signal.aborted) return { ...report, status: "incomplete" };
        const diff = JSON.stringify([
          source.testId,
          navigation.connectionId,
          navigation.currentSelector,
        ]);
        const candidate = candidates.get(diff) ?? {
          selector: navigation.currentSelector,
          targets: [],
        };
        candidate.targets.push({ runId, checkId });
        candidates.set(diff, candidate);
      } catch {
        // A stale or declined proposal never erases the original evidence.
        report.status = "incomplete";
        report.proposals.push({ runId, checkId, status: "unavailable" });
      }
    }
    // A submitted proposal advances the map revision. Combine equivalent
    // evidence and defer different edits until fresh runs prove them.
    const batches = [...candidates.values()].sort((a, b) => b.targets.length - a.targets.length);
    const selected = batches[0];
    if (!selected) return report;
    for (const batch of batches) {
      const deferred = batch.targets.slice(batch === selected ? 101 : 0);
      for (const target of deferred) report.proposals.push({ ...target, status: "deferred" });
    }
    if (signal.aborted) return { ...report, status: "incomplete" };
    const [first, ...equivalentTargets] = selected.targets.slice(0, 101);
    if (!first) return report;
    try {
      const { proposalId } = (await invoke("run.repair.propose", {
        ...first,
        ...(equivalentTargets.length ? { equivalentTargets } : {}),
        kind: "retarget",
        selector: selected.selector,
        reason:
          "Relay CI found a successful replacement control. Review the recorded evidence and rerun the original checks before accepting.",
      })) as { proposalId: string };
      if (!proposalId) throw new Error("Missing proposal id");
      report.proposals.push({ ...first, status: "proposed", proposalId });
    } catch {
      report.status = "incomplete";
      report.proposals.push({ ...first, status: "unavailable" });
    }
  } catch {
    report.status = "incomplete";
  }
  return report;
}

export function formatRepairs(report?: RepairReport, appId?: string) {
  if (!report) return "";
  const deferred = report.proposals.filter((p) => p.status === "deferred").length;
  const count = report.proposals.filter((p) => p.status === "proposed").length;
  const id = report.proposals.find((item) => item.status === "proposed")?.proposalId;
  return (
    "\n" +
    count +
    " selector " +
    (count === 1 ? "proposal" : "proposals") +
    " awaiting review from the latest 500 runs." +
    (deferred ? " " + deferred + " other edits deferred until the next run." : "") +
    (report.status === "incomplete" ? " Some repair evidence could not be checked." : "") +
    (id && appId
      ? "\nAfter approval, run relay ci " + shellWord(appId) + " --verify-repair " + shellWord(id)
      : "") +
    "\n"
  );
}
