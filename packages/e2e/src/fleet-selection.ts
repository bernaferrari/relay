import { writeFile } from "node:fs/promises";
import { desktopSelectionDigest } from "@relay/protocol/desktop-suite";
import { identifySelection, rehearsalTarget, type FleetPlan } from "./fleet-plan.js";
import { readEvidence, readFleetParts, readPlan } from "./fleet-report.js";

type Selection = ReturnType<typeof identifySelection>;
type Planned = Pick<FleetPlan, "target" | "shards">;

function selection(plan: Planned) {
  return identifySelection(
    plan.target,
    plan.shards.flatMap((shard) => shard.ids),
  );
}

export function selectionDigest(plan: Planned) {
  return selection(plan).selectionDigest;
}

/** The source of a baseline must have completed successfully. Never trust a
 * mutable summary, a partial portable assignment or a historical green label. */
export async function verifiedSelection(run: string, out?: string) {
  const { plan, parts } = await readFleetParts(run);
  if (parts.some((part) => part.status !== "passed"))
    throw Error("A reviewed selection requires a complete, verified passing run.");
  const lock = selection(plan);
  if (out !== undefined)
    await writeFile(out, JSON.stringify(lock, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  return {
    target: plan.target,
    tests: lock.caseHashes.length,
    selectionDigest: lock.selectionDigest,
    ...(plan.target === rehearsalTarget ? { offline: true } : {}),
  };
}

async function readBaseline(file: string): Promise<Selection> {
  const bytes = await readEvidence(file, 1024 * 1024);
  let value: Selection;
  try {
    value = JSON.parse(bytes.toString());
  } catch {
    throw Error("Expected a JSON selection baseline.");
  }
  if (
    value?.version !== 1 ||
    Object.keys(value).length !== 4 ||
    typeof value.target !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(value.target) ||
    !Array.isArray(value.caseHashes) ||
    value.caseHashes.length < 1 ||
    value.caseHashes.length > 10000 ||
    value.caseHashes.some(
      (hash, i, all) =>
        typeof hash !== "string" || !/^[a-f0-9]{64}$/.test(hash) || (i > 0 && all[i - 1] >= hash),
    ) ||
    value.selectionDigest !== desktopSelectionDigest(value.target, value.caseHashes)
  )
    throw Error("Invalid or inconsistent selection baseline.");
  return value;
}

/** Comparing a candidate only requires a valid plan and never authorizes a
 * new baseline. This can run in CI before launching any workers. */
export async function compareSelection(run: string, baseline: string) {
  const expected = await readBaseline(baseline);
  const actual = selection(await readPlan(run));
  const before = new Set(expected.caseHashes);
  const after = new Set(actual.caseHashes);
  return {
    status:
      actual.selectionDigest === expected.selectionDigest
        ? ("matches" as const)
        : ("changed" as const),
    expectedTarget: expected.target,
    target: actual.target,
    expectedTests: before.size,
    tests: after.size,
    removed: expected.caseHashes.filter((hash) => !after.has(hash)),
    added: actual.caseHashes.filter((hash) => !before.has(hash)),
  };
}
