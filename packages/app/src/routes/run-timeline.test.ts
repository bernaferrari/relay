import { expect, it } from "vitest";
import { navigateTimeline, runTimeline } from "./run-timeline";

const steps = (["setup", "test", "setup", "test", "test"] as const).map((phase, index) => ({
  id: String(index),
  index,
  title: "Step",
  evidenceCount: 0,
  phase,
  state: index % 2 === 0 ? ("failed" as const) : ("passed" as const),
}));

it("keeps original indexes and test numbers when navigating past collapsed setup steps", () => {
  const timeline = runTimeline(steps, 3, false);
  expect(timeline.rows.map((row) => [row.index, row.number])).toEqual([
    [1, 1],
    [3, 2],
    [4, 3],
  ]);
  expect(timeline.label).toBe("Test step 2 of 3");
  expect(navigateTimeline(timeline.rows, 0, "ArrowDown")).toBe(3);
  expect(navigateTimeline(timeline.rows, 1, "ArrowUp")).toBe(1);
  expect(navigateTimeline(timeline.rows, 1, "End")).toBe(4);
  expect(navigateTimeline(timeline.rows, 2, "Home")).toBe(1);
  expect(timeline.previousFailure).toBe(2);
  expect(timeline.nextFailure).toBe(4);
});
it("reveals a selected setup failure and never collapses an all-setup run", () => {
  const timeline = runTimeline(steps, 2, false);
  expect(timeline.setupVisible).toBe(true);
  expect(timeline.firstNonSetup).toBe(1);
  expect(timeline.rows).toHaveLength(5);
  expect(runTimeline(steps.slice(0, 1), 0, false).canToggleSetup).toBe(false);
});
