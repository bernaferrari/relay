import assert from "node:assert/strict";
import test from "node:test";
import type { Device } from "../device/device.js";
import { runReusableRecipe } from "./recipe-runner-reusable.js";
import type { Recipe } from "./recipes.js";
import type { TestJob } from "../session/session-contract.js";
import { pushBrowserNetworkStubArtifact } from "../session/session-provider-execution.js";

const device = {
  kind: "browser",
  command: { wait: async () => ({ ok: true }) },
} as unknown as Device;

function job(recipe: Recipe): TestJob {
  return {
    status: "running",
    resolvedInputs: {},
    artifacts: [],
    recipeSnapshot: recipe,
    recipeGraph: { [recipe.id]: recipe },
  } as unknown as TestJob;
}

test("active network stubs are frozen into a run artifact once", () => {
  const recipe = {
    id: "stubbed",
    title: "Stubbed",
    source: "custom",
    stubs: [
      { url: "**/api/cart", method: "GET" as const, json: [] },
      { url: "**/api/payment", method: "POST" as const, status: 500 },
    ],
    steps: [],
    createdAt: 1,
    updatedAt: 1,
  } satisfies Recipe;
  const owner = job(recipe);
  pushBrowserNetworkStubArtifact(owner);
  pushBrowserNetworkStubArtifact(owner);
  const artifacts = owner.artifacts.filter((artifact) => artifact.kind === "browser-network-stubs");
  assert.equal(artifacts.length, 1);
  const data = artifacts[0]!.data as {
    precedence: string;
    passthrough: string;
    stubs: Array<{ url: string; status: number; json: string }>;
  };
  assert.equal(data.precedence, "first-match-wins");
  assert.equal(data.passthrough, "unmatched-requests-continue");
  assert.deepEqual(
    data.stubs.map((stub) => [stub.url, stub.status, stub.json]),
    [
      ["**/api/cart", 200, "array"],
      ["**/api/payment", 500, "absent"],
    ],
  );
});

test("nested reusable flows cannot silently ignore their own network stubs", async () => {
  const child = {
    id: "child",
    title: "Child",
    source: "custom",
    stubs: [{ url: "**/api/child", json: [] }],
    steps: [],
    createdAt: 1,
    updatedAt: 1,
  } satisfies Recipe;
  const root = {
    id: "root",
    title: "Root",
    source: "custom",
    steps: [],
    createdAt: 1,
    updatedAt: 1,
  } satisfies Recipe;
  await assert.rejects(
    runReusableRecipe(
      device,
      "child",
      { log: () => {}, job: job(root), recipeGraph: { child } },
      async () => {},
    ),
    /root test, not inside a reusable flow/u,
  );
});
