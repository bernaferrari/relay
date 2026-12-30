import { fixtureAt } from "../fixture-at";
import { it, expect } from "vitest";
import type { FlowCase, FlowStatus } from "./model";
import {
  focusStep,
  initialTarget,
  previousSuccess,
  sharedPrefix,
  summarize,
  selectReport,
} from "./history";

function sample(id: string, status: FlowStatus): FlowCase {
  return {
    id,
    title: id,
    target: "mac",
    group: "Tools",
    status,
    runId: id,
    durationMs: 100,
    steps: [
      {
        label: "Open",
        status: "passed",
        key: "open",
        durationMs: 85,
        frame: "screenshot",
        actions: [{ label: "Click", status: "passed" }],
      },
      { label: "Verify", status, key: "verify", check: "Shows home", durationMs: 15 },
    ],
  };
}
const prior = sample("first", "passed");
const now = sample("first", "failed");
const second = sample("other", "passed");
const entries = [now, second, prior].map((item, i) => ({
  id: "r" + i,
  startedAt: 100 - i,
  durationMs: 100,
  status: item.status,
  cases: [item],
}));
const runs = entries.map(summarize);

it("shows a failed check before a slower passing action and skips unrelated baselines", () => {
  const target = initialTarget(runs, [now, second], "r0")!;
  expect(target.caseId).toBe(now.id);
  expect(previousSuccess(runs, target)?.id).toBe("r2");
  expect(previousSuccess(runs, { ...target, runId: "r2" })).toBeUndefined();
  expect(focusStep(now)).toBe(1);
  expect(focusStep(now, 0)).toBe(0);
  expect(focusStep(prior)).toBe(0);
});
it("removes all evidence and durations from cases omitted by a historical run", () => {
  const [missing, selected] = selectReport([now, second], entries[1]);
  expect(selected).toBe(second);
  if (!missing) throw Error("Expected a missing case");
  expect(missing.status).toBe("planned");
  expect(missing.durationMs).toBeUndefined();
  expect(missing.runId).toBeUndefined();
  expect(missing.steps[0]).toEqual({ status: "planned", key: "open", label: "Open" });
});
it("only aligns step evidence until the first divergent action for the same case and device", () => {
  expect(sharedPrefix(now, prior)).toBe(2);
  expect(sharedPrefix(now, { ...prior, target: "phone" })).toBe(0);
  expect(sharedPrefix(now, second)).toBe(0);
  expect(
    sharedPrefix(now, {
      ...prior,
      steps: [fixtureAt(prior.steps, 0), { ...fixtureAt(prior.steps, 1), check: "New condition" }],
    }),
  ).toBe(1);
  expect(
    sharedPrefix(now, {
      ...prior,
      steps: [{ ...fixtureAt(prior.steps, 0), to: "Other" }, fixtureAt(prior.steps, 1)],
    }),
  ).toBe(0);
});
it("keeps interrupted suite status separate from individual results", () => {
  const interrupted = summarize({ ...fixtureAt(entries, 0), status: "interrupted" });
  expect(interrupted.status).toBe("incomplete");
  expect(interrupted.results.get(now.id)?.status).toBe("failed");
});

it("keeps automatic timing baselines within the selected launch mode", () => {
  const target = { caseId: now.id, runId: "r0" };
  const background = { ...fixtureAt(runs, 0), launchMode: "background" as const };
  const shots = { ...fixtureAt(runs, 2), launchMode: "screenshots" as const };
  const previous = {
    ...fixtureAt(runs, 2),
    id: "older",
    startedAt: 50,
    launchMode: "background" as const,
  };
  expect(previousSuccess([background, shots, fixtureAt(runs, 2)], target)).toBeUndefined();
  expect(previousSuccess([background, shots, previous], target)).toBe(previous);
});
