import { expect, it } from "vitest";
import type { StoryAction, StoryStep } from "../data/run-story";
import { visibleActions } from "./run-story";

const action = (id: string, kind: StoryAction["kind"], state: StoryAction["state"] = "passed") =>
  ({ id, kind, label: id, state }) satisfies StoryAction;
const step = (...actions: StoryAction[]): StoryStep => ({
  id: "s",
  title: "Add to cart",
  state: "passed",
  actions,
});
const keepNone = { live: false, open: false, keep: () => false };

it("folds passing look-ups, waits and screenshots behind one disclosure", () => {
  const result = visibleActions(
    step(
      action("see", "verify"),
      action("tap", "tap"),
      action("wait", "wait"),
      action("shot", "screenshot"),
    ),
    keepNone,
  );
  expect(result.shown.map((item) => item.id)).toEqual(["tap"]);
  expect(result.hidden).toBe(3);
});

it("keeps failures, kept actions and live runs fully visible", () => {
  const failing = step(
    action("see", "verify", "failed"),
    action("wait", "wait"),
    action("tap", "tap"),
  );
  expect(visibleActions(failing, keepNone).shown).toHaveLength(3);
  const kept = step(
    action("see", "verify"),
    action("wait", "wait"),
    action("shot", "screenshot"),
    action("tap", "tap"),
  );
  expect(
    visibleActions(kept, { ...keepNone, keep: (item) => item.id === "shot" }).shown.map(
      (item) => item.id,
    ),
  ).toEqual(["shot", "tap"]);
  expect(visibleActions(kept, { ...keepNone, live: true }).hidden).toBe(0);
});

it("never folds a step to nothing or hides a single row", () => {
  expect(visibleActions(step(action("final", "screenshot")), keepNone).hidden).toBe(0);
  expect(visibleActions(step(action("a", "verify"), action("b", "verify")), keepNone).hidden).toBe(
    0,
  );
  expect(visibleActions(step(action("a", "verify"), action("t", "tap")), keepNone).hidden).toBe(0);
});
