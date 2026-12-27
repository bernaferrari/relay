import { writeFile } from "node:fs/promises";
import { fingerprint, rehearsalTarget, type FleetPlan, type Shard } from "./fleet-plan.js";
import { readFleetParts, type FleetPart } from "./fleet-report.js";

const reasons = {
  pending: "No worker claimed this shard.",
  unfinished: "No verified receipt. Check for side effects before repeating this work.",
  invalid: "Report or ownership could not be verified.",
  duplicate: "Multiple shards use the same execution ID.",
  deadline: "The result arrived after the deadline.",
  infrastructure: "Inspect setup, runner errors and the exit code.",
  unclean: "A single passing attempt with complete cleanup was required.",
};
type Counts = { tests: number; failures: number; errors: number; durationMs: number };
const empty = (): Counts => ({ tests: 0, failures: 0, errors: 0, durationMs: 0 });
const seconds = (ms: number) => (ms / 1000).toFixed(3);
const totals = (s: Counts) =>
  `tests="${s.tests}" failures="${s.failures}" errors="${s.errors}" skipped="0" time="${seconds(s.durationMs)}"`;

function problem(result: FleetPart) {
  if ("duplicate" in result) return "duplicate";
  if (!("tests" in result)) return result.status;
  if (result.late) return "deadline";
  if (result.infrastructure) return "infrastructure";
}

/** No source strings, logs, titles, test input or upstream messages enter XML.
 * The identity is stable even when a different slot takes the next run. */
function suite(plan: FleetPlan, shard: Shard, result: FleetPart) {
  const counts = empty();
  const { index } = shard;
  const assigned = plan.version === 2 ? plan.assignment[index - 1] : result.slot;
  const slot =
    Number.isInteger(assigned) && assigned >= 1 && assigned <= plan.machines
      ? Number(assigned)
      : "unknown";
  const issue = problem(result);
  const verified = new Map("tests" in result ? result.tests.map((t) => [t.id, t]) : []);
  const rows = shard.ids.map((id) => {
    const test = verified.get(id);
    const ms = test?.durationMs ?? 0;
    const validTime = Number.isFinite(ms) && ms >= 0 && ms <= Number.MAX_SAFE_INTEGER / 10000;
    const duration = validTime ? Math.round(ms) : 0;
    const reason = issue ?? (!test || !validTime ? "invalid" : test.clean ? undefined : "unclean");
    counts.tests++;
    counts.durationMs += duration;
    const start = `    <testcase classname="relay.e2e" name="case-${fingerprint(id)}" time="${seconds(duration)}"`;
    if (!reason) return start + "/>";
    const tag = reason === "unclean" ? "failure" : "error";
    if (tag === "failure") counts.failures++;
    else counts.errors++;
    const message = `Shard ${index}, slot ${slot}. ${reasons[reason]}`;
    return `${start}><${tag} type="relay.${reason}" message="${message}">${message}</${tag}></testcase>`;
  });
  const xml = [
    `  <testsuite name="relay.shard-${index}" ${totals(counts)}>`,
    `    <properties><property name="relay.slot" value="${slot}"/></properties>`,
    ...rows,
    "  </testsuite>",
  ].join("\n");
  return {
    xml,
    counts,
    incomplete: issue === "duplicate" || issue === "invalid" || !("tests" in result),
  };
}

/** Export a read-only snapshot from the plan and verified receipts. Never trust an editable summary. */
export async function writeFleetJUnit(run: string, out: string, expectedDigest?: string) {
  if (!/\.xml$/i.test(out)) throw Error("Choose a new .xml file");
  const { plan, parts } = await readFleetParts(run, undefined, expectedDigest);
  const counts = empty();
  let incomplete = false;
  const suites = parts.map((result, i) => {
    const group = suite(plan, plan.shards[i], result);
    counts.tests += group.counts.tests;
    counts.failures += group.counts.failures;
    counts.errors += group.counts.errors;
    counts.durationMs += group.counts.durationMs;
    incomplete ||= group.incomplete;
    return group.xml;
  });
  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites name="${plan.target === rehearsalTarget ? "relay.offline" : "relay"}" ${totals(counts)}>`,
    ...suites,
    "</testsuites>",
    "",
  ].join("\n");
  await writeFile(out, xml, { flag: "wx", mode: 0o600 });
  const status = incomplete ? "incomplete" : counts.failures || counts.errors ? "failed" : "passed";
  return { ...counts, status } as const;
}
