import { expect, it } from "vitest";
import { runHistoryByRun } from "./run-history-dots";

type Run = { id: string; testId?: string; batchId?: string; queuedAt: number; ok: boolean };
const run = (id: string, testId: string | undefined, queuedAt: number, ok = true): Run => ({
  id,
  ...(testId ? { testId } : {}),
  queuedAt,
  ok,
});

it("gives each run the trailing results of its own test, oldest first", () => {
  const history = runHistoryByRun(
    [run("c", "t1", 3, false), run("a", "t1", 1), run("x", "t2", 2), run("b", "t1", 2)],
    (item) => (item.ok ? "passed" : "failed"),
    (item) => item.queuedAt,
    2,
  );
  expect(history.get("a")).toEqual(["passed"]);
  expect(history.get("c")).toEqual(["passed", "failed"]);
  expect(history.get("x")).toEqual(["passed"]);
});

it("skips plan results and runs without a test", () => {
  const history = runHistoryByRun(
    [run("free", undefined, 1), { ...run("plan", "t1", 2), batchId: "b" }],
    () => "passed",
    (item) => item.queuedAt,
  );
  expect(history.size).toBe(0);
});
