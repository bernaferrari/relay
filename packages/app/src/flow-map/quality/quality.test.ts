import { fixtureAt } from "../../fixture-at";
import { describe, expect, it } from "vitest";
import type { MapRun } from "../history";
import type { FlowCase, FlowStatus } from "../model";
import { percent, selectRows, summarizeQuality } from "./quality";

function test(id: string): FlowCase {
  return { id, title: id, group: "Editor", target: "desktop", status: "planned", steps: [] };
}
function run(n: number, ...results: [string, FlowStatus, number?][]): MapRun {
  return {
    id: "run-" + n,
    startedAt: 5000 - n,
    status: "passed",
    results: new Map(results.map(([id, status, durationMs]) => [id, { status, durationMs }])),
  };
}

describe("Reliability across saved runs", () => {
  it("only scores actual verdicts for tests from the current inventory", () => {
    const stats = summarizeQuality(
      [test("save"), test("load"), test("empty")],
      [
        run(1, ["save", "failed"], ["load", "passed"], ["retired", "failed"]),
        run(2, ["save", "blocked"], ["load", "flaky"]),
        run(3, ["save", "skipped"], ["load", "running"]),
        run(4, ["save", "incomplete"], ["empty", "planned"]),
        run(5, ["save", "cancelled"]),
        { ...run(6), status: "incomplete" },
      ],
    );
    expect(stats).toMatchObject({
      rate: 1 / 3,
      decided: 3,
      flaky: 1,
      failed: 1,
      passed: 1,
      skipped: 1,
      unfinished: 3,
      running: 1,
    });
    expect(stats.columns[5]).toMatchObject({ total: 0, rate: undefined, unfinished: 0 });
    expect(fixtureAt(stats.rows, 2).rate).toBeUndefined();
    expect(fixtureAt(stats.rows, 0).links.incomplete?.run.id).toBe("run-2");
    expect(stats.sizes.map(({ key, count }) => [key, count])).toEqual([
      ["all", 3],
      ["failed", 1],
      ["mixed", 0],
      ["flaky", 1],
      ["incomplete", 1],
      ["slow", 0],
      ["none", 1],
    ]);
  });

  it("links the latest matching result even if the test recovered or has no result in the latest run", () => {
    const data = summarizeQuality(
      [test("save"), test("delete"), test("edit"), test("rename")],
      [
        run(1, ["edit", "failed"]),
        run(2, ["save", "passed", 3200], ["delete", "flaky"]),
        run(3, ["save", "failed", 4], ["edit", "passed", 2600]),
        run(4, ["save", "failed", 5]),
        run(5, ["save", "passed", 2300]),
        run(6, ["save", "passed", 1700]),
      ],
    );
    expect(fixtureAt(data.rows, 0).links.failed?.run.id).toBe("run-3");
    expect(fixtureAt(data.rows, 0).links.slow?.run.id).toBe("run-2");
    expect(fixtureAt(data.rows, 0).timing).toMatchObject({
      ms: 3200,
      baseline: 2000,
      delta: 1200,
      samples: 2,
      slow: true,
    });
    expect(selectRows(data.rows, "all", "attention", "").map((row) => row.item.title)).toEqual([
      "edit",
      "delete",
      "save",
      "rename",
    ]);
    expect(selectRows(data.rows, "failed", "slow", " edITor ").map((row) => row.item.id)).toEqual([
      "save",
      "edit",
    ]);
    expect(selectRows(data.rows, "none", "rate", "deskTOP").map((row) => row.item.id)).toEqual([
      "rename",
    ]);
    expect(selectRows(data.rows, "flaky", "name", "save")).toHaveLength(0);
    expect(fixtureAt(data.rows, 0).item.id).toBe("save");
  });

  it("does not classify sparse, concurrent, untimed or noisy passes as a slowdown", () => {
    const data = summarizeQuality(["a", "b", "c", "d", "e", "f"].map(test), [
      run(
        1,
        ["a", "passed", 2000],
        ["b", "passed", 2000],
        ["c", "passed", 1499],
        ["d", "passed", 10900],
        ["e", "passed"],
        ["f", "passed", 3000],
      ),
      { ...run(2, ["a", "passed", 100]), startedAt: 4999 },
      run(
        3,
        ["a", "passed", 1000],
        ["b", "passed", 1000],
        ["c", "passed", 1000],
        ["d", "passed", 10000],
        ["e", "passed", 1070],
        ["f", "passed", 2500],
      ),
      run(
        4,
        ["a", "flaky", 100],
        ["b", "passed"],
        ["c", "passed", 1000],
        ["d", "passed", 10000],
        ["e", "passed", 500],
        ["f", "passed", 2500],
      ),
    ]);
    expect(data.rows.map((row) => row.timing.slow)).toEqual([
      false,
      false,
      false,
      false,
      false,
      true,
    ]);
    expect(fixtureAt(data.rows, 0).timing.samples).toBe(1);
    expect(fixtureAt(data.rows, 4).timing.ms).toBeUndefined();
  });

  it("preserves rare failures and distinguishes zero passes from zero verdicts", () => {
    expect([undefined, 0, 0.00003, 0.11723, 0.99998, 1].map(percent)).toEqual([
      "—",
      "0%",
      "<0.1%",
      "11.7%",
      ">99.9%",
      "100%",
    ]);
  });
});
