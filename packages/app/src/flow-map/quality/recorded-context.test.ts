import { fixtureAt } from "../../fixture-at";
import { expect, it } from "vitest";
import type { FlowCase } from "../model";
import { previousSuccess, type History, type MapRun } from "../history";
import { summarizeQuality } from "./quality";
import { assess } from "./run-assessment";
import { series } from "./run-performance";
import { traceWindow } from "../desktop-diagnostics";
import { observedLayouts } from "../atlas/observed";

const item: FlowCase = {
  title: "Choose",
  id: "case",
  target: "Mac",
  status: "planned",
  group: "App",
  steps: [],
};
function run(
  startedAt: number,
  status: "passed" | "failed",
  initialState = "a",
  build = "1",
): MapRun {
  return {
    id: String(startedAt),
    startedAt,
    status,
    launchMode: "standard",
    results: new Map([
      [
        item.id,
        {
          build,
          platform: "macOS",
          status,
          initialState,
          durationMs: startedAt * 1000,
          ...(status === "failed" && { finding: "assertion" as const }),
        },
      ],
    ]),
  };
}
it("distinguishes recovery from inconsistent outcomes and matches timing baselines by conditions", () => {
  const entries = [
    run(5, "failed"),
    run(4, "passed", "a", "2"),
    run(3, "passed", "b"),
    run(2, "passed"),
    run(1, "passed"),
  ];
  const target = { runId: "5", caseId: item.id };
  expect(previousSuccess(entries, target)?.id).toBe("2");
  const partial = summarizeQuality([item], entries.slice(0, 3));
  expect(partial).toMatchObject({ mixed: 1, inconsistent: 0, flaky: 0 });
  const full = summarizeQuality([item], entries);
  expect(full).toMatchObject({ mixed: 1, inconsistent: 1, flaky: 0 });
  expect(fixtureAt(full.rows, 0).timing.samples).toBe(0);
  expect(series(fixtureAt(full.rows, 0).results).map((g) => [g.passes, g.p50, g.p95])).toEqual([
    [2, 1000, 2000],
    [1, 4000, 4000],
    [1, 3000, 3000],
  ]);
  expect(
    previousSuccess(
      [{ ...fixtureAt(entries, 0), launchMode: "background" }, ...entries.slice(1)],
      target,
    ),
  ).toBeUndefined();
});
it("only an active assertion exception changes investigation priority and never makes partial results green", () => {
  const history: History = {
    runs: [run(1, "failed")],
    select() {},
    overview: "All",
    read: async () => [],
    quarantine: [{ caseId: item.id, owner: "team-editor", reason: "QA-234", expiresAt: 10 }],
  };
  const check = (now: number) => {
    const focus = fixtureAt(summarizeQuality([item], history.runs).columns, 0);
    return assess({ cases: [item], history, focus }, now);
  };
  expect(check(9)).toMatchObject({ complete: false, blocking: 0, status: "Quarantined failures" });
  expect(check(10)).toMatchObject({ complete: false, blocking: 1 });
  fixtureAt(history.runs, 0).results.get(item.id)!.finding = "environment";
  expect(check(9).blocking).toBe(1);
  history.runs = [run(1, "passed")];
  history.benchmark = "1/100";
  expect(check(9).status).toBe("Series incomplete");
});
it("aligns samples with the step window and never connects different tests or builds", () => {
  const trace: NonNullable<FlowCase["observation"]> = {
    version: 1,
    mode: "trace",
    platform: "macOS",
    startedAt: 100,
    endedAt: 1000,
    states: ["a", "b", "a"].map((id, i) => ({
      id: id.repeat(16),
      at: 100 + i * 200,
      controls: 3,
      disabled: 1,
      roles: { button: 3 },
    })),
    samples: [110, 385, 900].map((at) => ({ at, cpuPercent: 12, rssBytes: 1024 })),
    video: { path: "desktop-window.mp4", startedAt: 150, endedAt: 940 },
  };
  const step = { startedAt: 260, durationMs: 180, label: "Choose", status: "passed" as const };
  const slice = traceWindow(trace, step)!;
  expect(slice.samples).toHaveLength(1);
  expect(slice.states).toHaveLength(1);
  expect(slice.offset).toBe(0.11);
  expect(slice.delay).toBeUndefined();
  expect(traceWindow(trace, { ...step, startedAt: 115 })).toMatchObject({ offset: 0, delay: 35 });
  const a = { ...item, steps: [step], observation: trace };
  const b = {
    ...a,
    id: "second",
    observation: { ...trace, states: [fixtureAt(trace.states, 1)], build: "3" },
  };
  const layouts = observedLayouts([a, b]);
  expect(layouts.length).toBe(3);
  expect(fixtureAt(layouts, 0).visits).toBe(2);
  expect([...fixtureAt(layouts, 1).names]).toEqual(["Choose"]);
  expect(fixtureAt(layouts, 2).from.size).toBe(0);
  expect(traceWindow(trace, { ...step, startedAt: 1200 })).toBeUndefined();
});
