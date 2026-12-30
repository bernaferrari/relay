import assert from "node:assert/strict";
import { test } from "node:test";
import { journeys, routes, type Route } from "./navigation.ts";

test("journeys and actions have distinct titles in the report", () => {
  function unique(titles: string[]) {
    const seen = new Set<string>();
    for (const title of titles) {
      const key = title.trim().toLowerCase();
      assert.ok(key, "Missing report title");
      assert.ok(!seen.has(key), `Duplicate report title: ${title}`);
      seen.add(key);
    }
  }
  unique(Object.values(journeys).map(({ title }) => title));
  unique(Object.values(routes).map(({ action }) => action));
});

test("each journey follows a connected path and every route is exercised", () => {
  const visited = new Set<Route>();
  for (const { title, steps } of Object.values(journeys)) {
    assert.ok(steps.length, `${title} has no steps`);
    let previous: Route | undefined;
    for (const step of steps) {
      if (previous) {
        assert.equal(routes[previous].to, routes[step].from, `${title}: ${previous} -> ${step}`);
      }
      assert.ok(routes[step].check.trim(), `${step} needs a postcondition`);
      visited.add(step);
      previous = step;
    }
  }
  assert.deepEqual(visited, new Set(Object.keys(routes)), "Unreferenced routes in the map");
});

test("only the matching one-time journey may create a project or send a request, exactly once", () => {
  for (const action of ["create", "send"] as const) {
    const uses = Object.entries(journeys).flatMap(([id, { steps }]) =>
      steps.filter((step) => step === action).map(() => id),
    );
    assert.deepEqual(uses, [action], `Unexpected uses of ${action}`);
  }
});
