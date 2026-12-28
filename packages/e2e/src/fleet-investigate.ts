import type { Report } from "e2e";
import { fingerprint, sha } from "./fleet-plan.js";
import { readFleetParts, type FleetPart } from "./fleet-report.js";

type Result = Report["run"]["results"][number];
const guidance = {
  pending: "No worker has claimed this shard. Check available slots and the deadline.",
  unfinished:
    "Check the worker and app state. A missing receipt does not prove the action never ran.",
  invalid: "Check the plan, owner and report on the worker. This evidence cannot be verified.",
  deadline: "The shard finished late. Review timings and capacity before scheduling the next run.",
  selector:
    "Compare the missing control with the last passing screen. Review a selector change only if the intended action is unchanged.",
  ambiguous:
    "Several controls matched. Scope the locator to the intended control before continuing.",
  assertion:
    "Compare the observed state with the expected behavior and the last passing build. Preserve the assertion.",
  setup: "Inspect the setup failure and test account before investigating dependent cases.",
  cleanup: "Inspect secondary errors and reset the desktop session before the next run.",
  infrastructure:
    "Check the app launch, runner dependencies and desktop permissions on the affected worker.",
  retry: "Review every attempt. A later pass alone cannot establish why an earlier attempt failed.",
  run: "Inspect run errors, setup and the process exit code in the shard report.",
  review: "Inspect the first failed action and its evidence before deciding whether to repeat it.",
};
type Kind = keyof typeof guidance;
type Finding = {
  id: string;
  kind: Kind;
  action: string;
  affected: number;
  shards: number[];
  cases: {
    id: string;
    shard: number;
    slot: number | null;
    line: number | null;
    step: number | null;
    history: "new" | "recurring" | "changed" | "unknown";
  }[];
};

const caseId = (id: string) => (/^[a-f0-9]{64}$/.test(id) ? id : sha(id));
const positive = (n?: number) => (n !== undefined && Number.isSafeInteger(n) && n > 0 ? n : null);

export function diagnose(result: Result) {
  const dirty = result.attempts.find((a) => a.cleanup !== "complete" || a.secondaryErrors.length);
  const attempt = dirty ?? result.attempts.find((a) => a.status === "failed") ?? result.attempts[0];
  const failed = attempt?.steps.filter((s) => s.status === "failed");
  const step = failed?.find((s) => s.api !== "test.step") ?? failed?.[0];
  const error = step?.error ?? attempt?.error;
  const source = step?.source ?? error?.source ?? result.source;
  function classify(): Kind {
    if (result.kind === "setup") return "setup";
    if (dirty) return "cleanup";
    if (error?.category === "infrastructure" || error?.category === "configuration")
      return "infrastructure";
    if (result.attempts.length > 1) return "retry";
    if (error?.code === "LOCATOR_AMBIGUOUS") return "ambiguous";
    if (error?.code === "LOCATOR_NOT_FOUND") return "selector";
    if (step?.kind === "assertion" || error?.code === "ASSERTION_FAILED") return "assertion";
    return "review";
  }
  const kind = classify();
  const mixed =
    kind === "retry" &&
    result.attempts.some((a) => a.status === "failed") &&
    result.attempts.some((a) => a.status === "passed");
  // Only use structured evidence to cluster results. Never publish labels, messages, filenames or values.
  const details = error?.details;
  const selector = details?.locator || (step?.kind === "locator" ? step.label : undefined);
  const signature = [
    kind,
    step?.api,
    error?.code,
    error?.phase,
    selector || [source?.file, source?.line],
    details?.expected,
    details?.observed,
    details?.matches,
  ];
  return {
    kind,
    mixed,
    key: fingerprint(mixed ? [...signature, "mixed"] : signature),
    line: positive(source?.line),
    step: step ? positive(step.index + 1) : null,
  };
}

async function collect(run: string, onPart?: (part: FleetPart) => void) {
  const findings = new Map<string, Finding>();
  const history = new Map<string, string>();
  const unique = new Set<string>();

  let completedCases = 0,
    totalCases = 0;
  let incomplete = false;
  const diagnoses = new Map<string, ReturnType<typeof diagnose>>();
  const setup = new Set<number>();
  const { plan, parts } = await readFleetParts(run, (shard) => ({
    capture(results) {
      const blocked = results.find(
        (r) =>
          r.kind === "setup" &&
          (r.status !== "passed" ||
            r.attempts.length !== 1 ||
            r.attempts[0]?.status !== "passed" ||
            r.attempts[0]?.cleanup !== "complete" ||
            r.attempts[0]?.secondaryErrors.length),
      );
      if (blocked) setup.add(shard.index);
      for (const r of results) {
        if (r.kind !== "test") continue;
        diagnoses.set(r.id, diagnose(blocked && !r.attempts.length ? blocked : r));
      }
    },
  }));
  for (const [index, shard] of plan.shards.entries()) {
    totalCases += shard.ids.length;
    const result = parts[index]!;
    onPart?.(result);
    const slot = positive(plan.version === 2 ? plan.assignment[shard.index - 1] : result.slot);
    function add(id: string, kind: Kind, diagnosis?: ReturnType<typeof diagnose>) {
      const key = diagnosis?.key ?? fingerprint([kind]);
      const finding: Finding = findings.get(key) ?? {
        id: key,
        kind,
        action:
          plan.version === 2 && kind === "pending"
            ? "A job result is missing. Check the original CI assignment and its artifact before repeating any actions."
            : guidance[kind],
        affected: 0,
        shards: [],
        cases: [],
      };
      findings.set(key, finding);
      if (finding.shards.at(-1) !== shard.index) finding.shards.push(shard.index);
      const safe = caseId(id);
      unique.add(safe);
      finding.cases.push({
        id: safe,
        shard: shard.index,
        slot: slot && slot <= plan.machines ? slot : null,
        line: diagnosis?.line ?? null,
        step: diagnosis?.step ?? null,
        history: "unknown",
      });
      finding.affected++;
    }
    if (!("tests" in result)) {
      incomplete = true;
      const reason =
        result.status === "pending" || result.status === "unfinished" ? result.status : "invalid";
      for (const id of shard.ids) add(id, reason);
      continue;
    }
    completedCases += result.tests.length;
    for (const test of result.tests) {
      if (result.late) add(test.id, "deadline");
      if (result.infrastructure) add(test.id, setup.has(shard.index) ? "setup" : "run");
      if (!test.clean) {
        const diagnosis = diagnoses.get(test.id)!;
        add(test.id, diagnosis.kind, diagnosis);
        history.set(caseId(test.id), diagnosis.key);
      } else if (!result.late && !result.infrastructure) history.set(caseId(test.id), "passed");
    }
  }
  const groups = [...findings.values()].sort(
    (a, b) => b.affected - a.affected || a.id.localeCompare(b.id),
  );
  const status = incomplete
    ? ("incomplete" as const)
    : groups.length
      ? ("failed" as const)
      : ("passed" as const);
  return {
    plan,
    history,
    report: { status, completedCases, totalCases, affectedCases: unique.size, groups },
  };
}

export async function investigateFleet(
  run: string,
  previous?: string,
  onPart?: (part: FleetPart) => void,
) {
  const { plan, report } = await collect(run, onPart);
  if (!previous) return report;
  const prior = await collect(previous);
  if (prior.plan.target !== plan.target || prior.plan.createdAt >= plan.createdAt)
    throw new Error("Choose an earlier run of the same target");
  for (const group of report.groups) {
    if (["pending", "unfinished", "invalid", "run", "deadline"].includes(group.kind)) continue;
    for (const item of group.cases) {
      const before = prior.history.get(item.id);
      if (before)
        item.history = before === "passed" ? "new" : before === group.id ? "recurring" : "changed";
    }
  }
  return {
    ...report,
    comparison: {
      sameBuild: plan.artifactDigest === prior.plan.artifactDigest,
      sameProject: plan.projectDigest === prior.plan.projectDigest,
      baseline: prior.report.status,
    },
  };
}
