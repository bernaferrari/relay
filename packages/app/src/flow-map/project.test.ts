import { fixtureAt } from "../fixture-at";
import type { E2EExecution, E2EProject } from "@relay/protocol";
import { expect, it } from "vitest";
import { projectCases } from "./project";

const step = {
  key: "open",
  from: "Start",
  to: "Ready",
  action: "Open project",
  check: "Original check",
};
const current = { ...step, check: "Revised check", to: "Other destination" };
const project: E2EProject = {
  id: "p",
  name: "Demo",
  path: "/demo",
  configFile: "config.ts",
  version: "0.26.1",
  harness: "e2e",
  openedAt: 0,
  updatedAt: 0,
  tests: ["a", "b"].map((id) => ({
    id,
    file: "test.ts",
    target: "Mac",
    agent: "default",
    disposition: "run",
    title: "Cloud · " + id,
    titlePath: [id],
    mapSteps: [current],
  })),
};
const result = {
  runId: "r",
  title: "a",
  status: "succeeded",
  caseId: "a",
  durationMs: 42,
  stepsKind: "named" as const,
  steps: [{ label: step.action, status: "passed" as const, durationMs: 37 }],
  mapSteps: [step],
};
const execution: E2EExecution = {
  id: "exec",
  projectId: "p",
  startedAt: 0,
  logs: "",
  status: "complete",
  runIds: ["r"],
  results: [result],
};

it("preserves the run's original checks after project edits and keeps unrun cases planned", () => {
  const [a, b] = projectCases(project, execution);
  if (!a || !b) throw Error("Expected both project cases");
  expect(a).toMatchObject({
    status: "passed",
    title: "a",
    group: "Cloud",
    target: "Mac",
    runId: "r",
    durationMs: 42,
  });
  expect(a.steps[0]).toMatchObject({
    status: "passed",
    durationMs: 37,
    check: step.check,
    to: step.to,
  });
  expect(b.steps[0]).toMatchObject({ status: "planned", check: current.check });
  expect(projectCases(project)[0]?.steps[0]?.check).toBe(current.check);
});

it("never joins today's checks onto legacy history or generic actions", () => {
  for (const entry of [
    { ...result, mapSteps: undefined },
    { ...result, stepsKind: "actions" as const },
    { ...result, mapSteps: [{ ...step, action: "Edited" }] },
  ]) {
    const a = fixtureAt(projectCases(project, { ...execution, results: [entry] }), 0);
    expect(a.steps).toEqual(result.steps);
    expect(a.unbound || a.mismatch).toBe(true);
  }
});

it("only displays a failed or truncated prefix as executed and preserves unvisited checks", () => {
  const partial = {
    ...result,
    status: "failed",
    mapSteps: [step, { ...step, key: "next", action: "Next" }],
    steps: [{ ...fixtureAt(result.steps, 0), status: "failed" as const }],
    stepsTruncated: true,
  };
  const a = fixtureAt(projectCases(project, { ...execution, results: [partial] }), 0);
  expect(a.status).toBe("failed");
  expect(a.truncated).toBe(true);
  expect(a.steps.map((s) => s.status)).toEqual(["failed", "planned"]);
  expect(fixtureAt(a.steps, 1).durationMs).toBeUndefined();
});

it("ignores unrelated projects, run IDs and cases even when titles coincide", () => {
  for (const override of [
    { projectId: "other" },
    { runIds: ["different"] },
    { selectedCaseId: "b" },
  ]) {
    const a = fixtureAt(projectCases(project, { ...execution, ...override }), 0);
    expect(a.runId).toBeUndefined();
    expect(a.status).toBe("planned");
  }
  const single = { ...execution, results: [], selectedCaseId: "b" };
  expect(projectCases(project, { ...single, status: "running" }).map((t) => t.status)).toEqual([
    "planned",
    "running",
  ]);
  expect(projectCases(project, { ...single, status: "interrupted" }).map((t) => t.status)).toEqual([
    "planned",
    "incomplete",
  ]);
});
