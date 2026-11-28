import assert from "node:assert/strict";
import test from "node:test";
import { acquirePreparedSessionDevice } from "./session-provider-execution.js";
import type { TestJob } from "./session-contract.js";

test("network stubs fail closed before a native target can run them", async () => {
  const job = {
    targetKind: "device",
    platform: "android",
    recipeSnapshot: {
      id: "stubbed-native",
      title: "Stubbed native",
      source: "custom",
      stubs: [{ url: "**/api/cart", json: [] }],
      steps: [],
      createdAt: 1,
      updatedAt: 1,
    },
  } as unknown as TestJob;
  await assert.rejects(
    acquirePreparedSessionDevice(job, { browserTarget: null }, () => {}),
    /Network stubs are supported only for browser tests/u,
  );
});

test("network stubs fail closed before a provider browser session can run them", async () => {
  const job = {
    targetKind: "browser",
    platform: "browser",
    recipeSnapshot: {
      id: "stubbed-provider",
      title: "Stubbed provider",
      source: "custom",
      stubs: [{ url: "**/api/cart", json: [] }],
      steps: [],
      createdAt: 1,
      updatedAt: 1,
    },
  } as unknown as TestJob;
  await assert.rejects(
    acquirePreparedSessionDevice(
      job,
      { browserTarget: null, providerDevice: {} as never },
      () => {},
    ),
    /Network stubs require a local browser proof target/u,
  );
});
