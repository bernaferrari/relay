import { lstat, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import type { Report } from "e2e";
import { fingerprint, treeDigest } from "./fleet-plan.js";
import { readFleetParts } from "./fleet-report.js";

type Result = Report["run"]["results"][number];

// Read only sealed shard receipts and replay upstream validation. Never trust an
// editable summary, a copied screenshot or the outcome asserted by a proposal.
async function evidence(run: string, id: string, verification: boolean) {
  if (!/^[a-f0-9]{64}$/.test(id)) throw new Error("Use a full E2E case ID");
  let selected: readonly Result[] = [];
  const { plan, parts } = await readFleetParts(run, (shard) =>
    shard.ids.includes(id)
      ? {
          capture(results) {
            selected = results;
          },
        }
      : undefined,
  );
  const index = plan.shards.findIndex((s) => s.ids.includes(id));
  if (index < 0) throw new Error("This case is outside the plan");
  const checked = parts[index]!;
  if (
    !("tests" in checked) ||
    checked.late ||
    checked.infrastructure ||
    (verification
      ? checked.status !== "passed"
      : checked.status !== "failed" || checked.exitCode !== 1)
  )
    throw new Error(
      verification
        ? "A verified, clean second shard is required"
        : "A verified, on-time failed shard is required",
    );
  const result = selected.find((r) => r.kind === "test" && r.id === id);
  const attempt = result?.attempts[0];
  if (
    !result ||
    result.platform !== "macos" ||
    result.targetId !== plan.target ||
    result.expectedFailure ||
    result.serialGroupId ||
    result.attempts.length !== 1 ||
    !attempt ||
    !attempt.id ||
    attempt.expectedFailure ||
    attempt.cleanup !== "complete" ||
    attempt.secondaryErrors.length ||
    attempt.skip ||
    result.skip
  )
    throw new Error("Expected one independent macOS attempt with complete cleanup");
  return { plan, checked, result, attempt };
}

function label(value: string) {
  if (
    typeof value !== "string" ||
    !value ||
    value !== value.trim() ||
    value.length > 256 ||
    /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(value)
  )
    throw new Error("Choose a single plain control label or test ID");
  return JSON.stringify(value);
}

function change(before: Awaited<ReturnType<typeof evidence>>, replacement: string) {
  const { result, attempt } = before;
  const step = attempt.steps.at(-1);
  const detail = step?.error?.details;
  if (
    result.status !== "failed" ||
    attempt.status !== "failed" ||
    attempt.error?.code !== "LOCATOR_NOT_FOUND" ||
    attempt.error.phase !== "body" ||
    step?.status !== "failed" ||
    step.kind !== "locator" ||
    step.api !== "locator.tap" ||
    step.error?.code !== "LOCATOR_NOT_FOUND" ||
    !detail ||
    step.label !== detail.locator ||
    !Number.isFinite(detail.waitedMs) ||
    (detail.matches !== undefined && detail.matches !== 0) ||
    !Number.isSafeInteger(step.source.line) ||
    step.source.line <= result.source.line ||
    step.source.file !== result.file ||
    step.error.source?.line !== step.source.line ||
    step.error.source.file !== result.file ||
    attempt.steps.slice(0, -1).some((s) => s.status !== "passed") ||
    !/^tests\/(launch|recording-[0-9a-f]{16})\.e2e\.ts$/.test(result.file)
  )
    throw new Error("Expected a missing tap target in a Relay desktop recording");
  // Reconstruct exactly the generator's tap statement from the failed
  // locator. No regular-expression replacement over arbitrary source.
  const old = detail.testId ?? detail.name;
  if (!old || replacement === old || (detail.testId && detail.role))
    throw new Error("Choose a different verified role label or test ID");
  const role = detail.testId ? null : label(detail.role ?? "");
  const render = (raw: string) => {
    const value = label(raw);
    const query = role
      ? "getByRole(" + role + ", " + value + ", { exact: true })"
      : "getByTestId(" + value + ")";
    const name = role ? "getByRole(" + role + ", name: " + value + ")" : query;
    return { name, source: "  await screen." + query + ".tap();" };
  };
  const original = render(old);
  const revised = render(replacement);
  if (original.name !== step.label)
    throw new Error("The reported target does not match its locator");
  return {
    file: result.file,
    line: step.source.line,
    before: original.source,
    after: revised.source,
    expected: revised.name,
  };
}

type Input = { run: string; project: string; id: string; replacement: string };

async function reconstruct(input: Input, verification: boolean) {
  const source = await evidence(input.run, input.id, false);
  const edit = change(source, input.replacement);
  const root = await realpath(input.project);
  const path = join(root, edit.file);
  if ((await realpath(path)) !== path || !(await lstat(path)).isFile())
    throw new Error("Use a regular test file inside the reviewed project");
  const raw = await readFile(path);
  const lines = raw.toString("utf8").split("\n");
  if (
    !Buffer.from(lines.join("\n")).equals(raw) ||
    lines[edit.line - 1] !== (verification ? edit.after : edit.before)
  )
    throw new Error("Source line differs from the exact recorded action");
  const checks = lines.flatMap((line, i) => {
    const match = /^ +await expect\(screen\..+\)\.(toBeVisible|toBeHidden|toHaveValue)\(/.exec(
      line,
    );
    return match ? [{ line: i + 1, api: "expect." + match[1] }] : [];
  });
  if (!checks.some(({ line }) => line > edit.line))
    throw new Error("A later recorded assertion is required");
  const digest = async (line: string) => {
    lines[edit.line - 1] = line;
    return treeDigest(root, true, { name: edit.file, bytes: Buffer.from(lines.join("\n")) });
  };
  if ((await digest(edit.before)) !== source.plan.projectDigest)
    throw new Error("Original source, assertions or project inputs have changed");
  const projectDigest = await digest(edit.after);
  if (
    projectDigest === source.plan.projectDigest ||
    (await treeDigest(root, true)) !== (verification ? projectDigest : source.plan.projectDigest)
  )
    throw new Error("The project does not match the proposed single change");
  const proposal = {
    version: 1,
    caseId: input.id,
    planDigest: fingerprint(source.plan),
    failedRunId: fingerprint(source.checked.runId),
    failedAttempt: fingerprint(source.attempt.id),
    projectDigest,
    replacement: input.replacement,
    file: edit.file,
    line: edit.line,
    before: edit.before,
    after: edit.after,
    assertions: checks.length,
  };
  return { source, proposal, edit, checks, bytes: Buffer.from(lines.join("\n")) };
}

export async function proposeRepair(input: Input) {
  return (await reconstruct(input, false)).proposal;
}

type Review = { run: string; project: string; proposal: string };
async function reviewedRepair(input: Review, verification: boolean) {
  const info = await lstat(input.proposal);
  if (!info.isFile() || info.size > 16384) throw new Error("Choose a regular proposal file");
  const proposal = JSON.parse(await readFile(input.proposal, "utf8"));
  const rebuilt = await reconstruct(
    { ...input, id: proposal.caseId, replacement: proposal.replacement },
    verification,
  );
  if (fingerprint(proposal) !== fingerprint(rebuilt.proposal))
    throw new Error("The proposal does not match the original evidence");
  return rebuilt;
}

export async function stageInputs(input: Review) {
  const { proposal, bytes } = await reviewedRepair(input, false);
  return { proposal, bytes };
}

export async function verifyRepair(input: Review & { after: string }) {
  const { source, proposal, edit, checks } = await reviewedRepair(input, true);
  const next = await evidence(input.after, proposal.caseId, true);
  if (
    next.plan.createdAt < source.checked.finishedAt ||
    next.plan.target !== source.plan.target ||
    next.plan.artifactDigest !== source.plan.artifactDigest ||
    next.plan.inventoryDigest !== source.plan.inventoryDigest ||
    next.plan.projectDigest !== proposal.projectDigest ||
    next.checked.runId === source.checked.runId ||
    next.attempt.id === source.attempt.id ||
    next.result.file !== source.result.file ||
    next.result.testId !== source.result.testId ||
    next.attempt.error ||
    next.attempt.steps.some((s) => s.status !== "passed" || s.error)
  )
    throw new Error(
      "Expected a fresh, clean run of the exact change against the same build and selection",
    );
  const index = source.attempt.steps.length - 1;
  const tap = next.attempt.steps[index];
  if (
    !tap ||
    tap.api !== "locator.tap" ||
    tap.kind !== "locator" ||
    tap.label !== edit.expected ||
    tap.source.file !== edit.file ||
    tap.source.line !== edit.line ||
    source.attempt.steps.slice(0, index).some((s, i) => {
      const current = next.attempt.steps[i];
      return (
        !current ||
        current.api !== s.api ||
        current.label !== s.label ||
        current.source.line !== s.source.line ||
        current.source.file !== s.source.file
      );
    })
  )
    throw new Error("The revised tap was not confirmed in the same sequence");
  const executed = next.attempt.steps.filter(
    (s) => s.kind === "assertion" && s.source.file === edit.file,
  );
  if (
    executed.length !== checks.length ||
    checks.some(
      ({ line, api }, i) =>
        executed[i].source.line !== line ||
        executed[i].api !== api ||
        (line > edit.line && executed[i].index <= tap.index),
    )
  )
    throw new Error(
      "Every original check must execute and pass, including the check after the revised action",
    );
  return {
    status: "verified",
    caseId: proposal.caseId,
    assertions: checks.length,
    build: next.plan.artifactDigest,
    originalPlan: proposal.planDigest,
    verifiedPlan: fingerprint(next.plan),
    shard: next.checked.index,
  };
}
