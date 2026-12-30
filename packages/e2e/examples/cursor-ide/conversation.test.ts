import assert from "node:assert/strict";
import { test } from "node:test";
import type { Screen } from "e2e";
import { reviewConversation } from "./conversation.ts";
import { journeys } from "./navigation.ts";

test("saved chat review refuses a covered app before any control or chat interaction", async () => {
  const prior = process.env.RELAY_E2E_BACKGROUND;
  process.env.RELAY_E2E_BACKGROUND = "1";
  try {
    const screen = new Proxy({} as Screen, {
      get() {
        throw Error("Touched the UI");
      },
    });
    await assert.rejects(reviewConversation(screen, "1234ABCD"), /foreground/);
  } finally {
    if (prior === undefined) delete process.env.RELAY_E2E_BACKGROUND;
    else process.env.RELAY_E2E_BACKGROUND = prior;
  }
});

test("saved transcript checks cannot opt into background delivery, project creation or sending", () => {
  const reviews = Object.values(journeys).filter((j) =>
    j.steps.some((step) => step === "reopenProject"),
  );
  assert.ok(reviews.length >= 1);
  for (const journey of reviews) {
    assert.notEqual("background" in journey && journey.background, true);
    assert.equal(
      journey.steps.some((k) => k === "create" || k === "compose" || k === "send"),
      false,
    );
    assert.deepEqual(journey.steps.slice(0, 4), [
      "newChat",
      "reopenProject",
      "reopenChat",
      "result",
    ]);
  }
});
