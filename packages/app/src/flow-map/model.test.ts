import { fixtureAt } from "../fixture-at";
import { expect, it } from "vitest";
import {
  aggregate,
  filterCases,
  layout,
  pathFor,
  routesFrom,
  type FlowCase,
  type FlowStep,
} from "./model";
import { fit, focus, miniGeometry, wire, zoomAt } from "./geometry";

function action(key: string): FlowStep {
  return {
    key,
    label: "Open " + key,
    from: "Home",
    to: "Details",
    check: "Shows " + key,
    status: "passed",
  };
}

function sample(id: string, steps: FlowStep[]): FlowCase {
  return { id, title: "Test " + id, group: "Projects", target: "Mac", status: "passed", steps };
}

it("only shares the identical portion of a declared path on the same target", () => {
  const first = sample("first", [action("a"), action("b"), action("a")]);
  const second = sample("second", [{ ...action("a"), status: "failed" }, action("c"), action("a")]);
  const cases = [
    first,
    second,
    { ...sample("third", [action("a")]), target: "iPhone" },
    sample("fourth", [{ ...action("a"), check: "Check title" }]),
    sample("fifth", [{ ...action("a"), to: "Different dialog" }]),
  ];
  const map = layout("Suite", cases, "paths");
  const path = (id: string) => pathFor(map.byCase.get(id)!);
  expect(fixtureAt(path("first"), 1)).toBe(path("second")[1]);
  expect(fixtureAt(path("first"), 1).status).toBe("failed");
  expect(fixtureAt(path("first"), 1).tests).toEqual([first, second]);
  expect(path("first")[3]).not.toBe(path("second")[3]);
  expect(fixtureAt(path("first"), 1)).not.toBe(path("first")[3]);
  expect(fixtureAt(map.nodes, 0).children).toHaveLength(4);
  expect(new Set(map.nodes.map((n) => n.id)).size).toBe(map.nodes.length);
});

it("keeps ambiguous recorded actions separate even if the label or key equals a case ID", () => {
  const map = layout(
    "Suite",
    [
      sample("a", [{ ...action("a"), key: undefined }]),
      sample("b", [action("a")]),
      sample("c", [{ ...action("a"), key: undefined }]),
    ],
    "paths",
  );
  expect(fixtureAt(map.nodes, 0).children).toHaveLength(3);
});

it("lays out connected and non-overlapping folded paths of every length", () => {
  for (const count of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 128, 256]) {
    const graph = layout(
      "Suite",
      [
        sample(
          "one",
          Array.from({ length: count }, () => action("loop")),
        ),
      ],
      "paths",
    );
    expect(graph.nodes).toHaveLength(count + 2);
    const path = pathFor(graph.byCase.get("one")!);
    for (const [i, node] of path.entries()) {
      expect(
        node.x >= 0 &&
          node.y >= 0 &&
          node.x + node.width <= graph.width &&
          node.y + node.height <= graph.height,
      ).toBe(true);
      if (!i) continue;
      const prev = fixtureAt(path, i - 1);
      expect(wire(node)).not.toMatch(/NaN|undefined/);
      if (node.incoming === "top") {
        expect(prev.outgoing).toEqual("bottom");
        expect(prev.x + prev.width / 2).toBe(node.x + node.width / 2);
        expect(prev.y + prev.height).toBeLessThan(node.y);
      } else if (node.incoming === "right") {
        expect(prev.outgoing).toEqual("left");
        expect(prev.x).toBeGreaterThan(node.x + node.width);
      } else expect(prev.x + prev.width).toBeLessThan(node.x);
    }
  }
});

it("fits long branches and keeps the cursor anchored while zooming", () => {
  const graph = layout(
    "Suite",
    [
      sample(
        "one",
        Array.from({ length: 256 }, () => action("open")),
      ),
      sample("two", []),
    ],
    "paths",
  );
  const stage = { width: 360, height: 600 };
  const camera = fit(graph, stage);
  expect(camera.x + camera.zoom * graph.width).toBeLessThanOrEqual(stage.width);
  const cursor = { x: 121, y: 49 };
  const zoomed = zoomAt(camera, cursor, camera.zoom * 2);
  expect((cursor.x - camera.x) / camera.zoom).toBeCloseTo((cursor.x - zoomed.x) / zoomed.zoom);
  expect((cursor.y - camera.y) / camera.zoom).toBeCloseTo((cursor.y - zoomed.y) / zoomed.zoom);
  const leaf = graph.byCase.get("one")!;
  const selection = focus(camera, stage, leaf);
  expect(selection.zoom).toBeGreaterThan(0.7);
  expect(focus(selection, stage, leaf)).toBe(selection);
  const mini = miniGeometry(graph, selection, stage);
  expect(mini.left + mini.w).toBeLessThanOrEqual(mini.width + 0.00001);
});

it("bounds shared previews and never substitutes a sibling capture for a failure", () => {
  const cases = ["one", "two", "three"].map((id) =>
    sample(id, [{ ...action("start"), frame: id + ".png" }]),
  );
  const shared = () => fixtureAt(layout("Suite", cases, "paths").nodes, 1);
  expect(shared().previews?.map((preview) => preview.id)).toEqual(["one", "two"]);
  const last = fixtureAt(fixtureAt(cases, 2).steps, 0);
  last.status = "failed";
  expect(shared().previews?.map((preview) => preview.id)).toEqual(["three"]);
  delete last.frame;
  expect(shared().previews).toBeUndefined();
});

it("opens a tall path map on the shared sequence even with long secondary branches", () => {
  const main = Array.from({ length: 12 }, (_, i) =>
    sample(String(i), [action("start"), action("choose"), action("finish-" + i)]),
  );
  const others = Array.from({ length: 8 }, (_, i) =>
    sample("extra-" + i, [action("start"), action("other-" + i)]),
  );
  const graph = layout("Suite", [...main, ...others, sample("last", [action("exit")])], "paths");
  const path = pathFor(graph.byCase.get("0")!);
  const camera = fit(graph, { width: 1076, height: 693 }, true);
  for (const node of path.slice(0, 3)) {
    expect(node.y + node.height / 2).toBeCloseTo(graph.entryY!);
    const top = camera.y + camera.zoom * node.y;
    expect(top).toBeGreaterThan(16);
    expect(top + node.height * camera.zoom).toBeLessThan(613);
  }
});

it("reserves screenshot height only along its own path and opens on the branching root", () => {
  const cases = Array.from({ length: 40 }, (_, i) =>
    sample(String(i), [
      action("branch-" + Math.floor(i / 2)),
      { ...action("choice-" + i), ...(i === 0 && { frame: "capture.png" }) },
    ]),
  );
  const graph = layout("Suite", cases, "paths");
  const steps = cases.map((item) => graph.byCase.get(item.id)!.parent!);
  expect(fixtureAt(steps, 0).height).toBeGreaterThan(fixtureAt(steps, 1).height);
  for (const [index, step] of steps.slice(1).entries()) {
    expect(step.y - (fixtureAt(steps, index).y + fixtureAt(steps, index).height)).toBe(20);
  }
  const stage = { width: 1076, height: 693 };
  const camera = fit(graph, stage, true);
  const root = fixtureAt(graph.nodes, 0);
  const top = camera.y + root.y * camera.zoom;
  expect(camera.zoom).toBeGreaterThan(0.7);
  expect(top).toBeGreaterThan(16);
  expect(top + root.height * camera.zoom).toBeLessThan(stage.height - 80);
  expect(camera.y).toBeLessThan(0);
  const all = fit(graph, stage);
  expect(all.y).toBeGreaterThanOrEqual(16);
  expect(all.y + graph.height * all.zoom).toBeLessThanOrEqual(stage.height - 64);
  expect(fit(layout("Suite", cases, "tree"), stage, true).y).toBe(16);
});

it("filters the whole suite, including later pages and assertions", () => {
  const suite = Array.from({ length: 800 }, (_, i) => sample(String(i), [action("item-" + i)]));
  fixtureAt(suite, 799).status = "flaky";
  expect(filterCases(suite, "  SHOWS ITEM-799 ", "attention")).toEqual([fixtureAt(suite, 799)]);
  expect(filterCases(suite, "", "passed")).toHaveLength(799);
  expect(aggregate(suite.map((t) => t.status))).toBe("flaky");
  expect(layout("Suite", suite.slice(0, 40), "tree", "Page 1 of 20").nodes[0]?.scope).toBe(
    "Page 1 of 20",
  );
});

it("links actions that start from the selected destination across branches without joining different targets", () => {
  const start = sample("start", [action("project"), { ...action("send"), from: "Details" }]);
  const other = sample("other", [{ ...action("review"), from: "Details" }]);
  const shared = sample("shared", [{ ...action("send"), from: "Details" }]);
  const phone = { ...sample("phone", [{ ...action("mobile"), from: "Details" }]), target: "phone" };
  const graph = layout("Suite", [start], "paths");
  const choices = routesFrom(
    [other, shared, start, phone],
    fixtureAt(pathFor(graph.byCase.get("start")!), 1),
  );
  expect(choices.map((t) => [t.item.id, t.index])).toEqual([
    ["other", 0],
    ["start", 1],
  ]);
});

it("stacks a phone trace into one readable column", () => {
  const map = layout(
    "Suite",
    [sample("one", [action("a"), action("b"), action("c")])],
    "paths",
    undefined,
    true,
  );
  const camera = fit(map, { width: 375, height: 762 }, true);
  expect(camera.zoom).toBe(1);
  expect(camera.y).toBeGreaterThanOrEqual(60);
  expect(map.nodes.slice(1).every((n) => n.incoming === "top")).toBe(true);
  expect(map.nodes.every((n) => n.x + n.width / 2 === map.width / 2)).toBe(true);
});
