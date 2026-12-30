import { fixtureAt } from "../../fixture-at";
/** @jsxImportSource react */
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { History, MapRun } from "../history";
import type { FlowCase } from "../model";
import { summarizeQuality } from "./quality";
import { RunAssessment } from "./run-assessment";

const item: FlowCase = {
  id: "case",
  title: "Open",
  group: "Editor",
  status: "planned",
  steps: [],
  target: "Mac",
};

function run(index: number, initialState?: string, status: "passed" | "failed" = "passed"): MapRun {
  return {
    id: String(index),
    startedAt: index,
    status,
    results: new Map([[item.id, { status, initialState }]]),
  };
}

function render(runs: MapRun[], benchmark?: string, cases = [item], visible = runs) {
  const history: History = {
    runs,
    benchmark,
    select() {},
    read: async () => [],
    overview: "Latest",
  };
  const data = summarizeQuality(cases, visible);
  return renderToStaticMarkup(
    <RunAssessment
      cases={cases}
      data={data}
      focus={fixtureAt(data.columns, 0)}
      history={history}
      onReview={() => {}}
    />,
  );
}

it("reports recorded benchmark attempts and starting layouts without grading the series from the focused pass", () => {
  const runs = Array.from({ length: 100 }, (_, i) =>
    run(i, i < 50 ? "a" : "b", i === 90 ? "failed" : "passed"),
  );
  const full = render(runs, "100/100");
  expect(full).toContain("100 of 100 attempts recorded");
  expect(full).toContain("2 starting layouts");
  expect(full).toContain("Compare results within each layout");
  expect(full).toContain("1 test with both passes and failures");
  expect(full).not.toMatch(/verdict|all checks passed|this run passed|1 of 1 test/i);
  const filtered = render(runs, "100/100", [item], runs.slice(0, 10));
  expect(filtered).toContain("2 starting layouts");
  expect(filtered).toContain("10 shown");
});

it("retains incomplete progress and never invents a layout", () => {
  const partial = render([run(1)], "1/100");
  expect(partial).toContain("Series incomplete");
  expect(partial).toContain("1 of 100 attempts recorded");
  expect(partial).not.toContain("layout");
  const failed = render([run(1, "a", "failed")], "1/1");
  expect(failed).toContain("Selected attempt needs review");
  expect(failed).toContain("1 attempt recorded");
  expect(failed).toContain("1 starting layout recorded");
});

it("limits coverage to tests checked in the focused run", () => {
  const cases = [
    item,
    ...Array.from({ length: 6 }, (_, index) => ({ ...item, id: "test" + index })),
  ];
  const partial = render([run(1)], undefined, cases);
  expect(partial).toContain("1 of 7 tests checked in this run");
  expect(partial).toContain("Partial coverage");
  expect(partial).not.toContain("passed");
  const single = render([run(1)]);
  expect(single).toContain("This run passed");
  expect(single).toContain("1 test checked");
  expect(single).not.toContain("1 of 1");
});
