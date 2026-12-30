import assert from "node:assert/strict";
import test from "node:test";
import { recipeStepSchema } from "@relay/protocol";
import { parseRecipeYaml } from "./recipe-yaml.js";
import { validateRecipeSteps } from "./recipe-validation.js";

test("the YAML and wire contracts both reject misspelled wait options at the original step", () => {
  for (const kind of ["wait-for", "wait-response"]) {
    const step = { kind, target: { label: "Pay" }, timeotMs: 5000 };
    assert.equal(recipeStepSchema.safeParse(step).success, false);
    const yaml = `schemaVersion: 1
id: checkout
name: Checkout
steps:
  - kind: sleep
    ms: 1
  - kind: ${kind}
    target: {label: Pay}
    timeotMs: 5000
`;
    assert.throws(() => parseRecipeYaml(yaml), /step 2: unknown field: timeotMs/u);
    assert.deepEqual(parseRecipeYaml(yaml.replace("timeotMs", "timeoutMs")).steps[1], {
      kind,
      target: { label: "Pay" },
      timeoutMs: 5000,
    });
  }
});

test("unknown keys cannot disappear during normalization of device, control, judge and checkpoint steps", () => {
  for (const step of [
    { kind: "app", action: "open", app: "demo" },
    { kind: "repeat", recipeId: "demo", count: 2 },
    { kind: "act", intent: "Pay" },
    { kind: "pause", message: "Ready" },
  ]) {
    assert.throws(
      () => validateRecipeSteps([{ ...step, mistyped: true }]),
      /step 1: unknown field: mistyped/u,
    );
  }
  assert.throws(
    () =>
      validateRecipeSteps([
        {
          kind: "pause",
          message: "Ready",
          verifyAfter: { target: { label: "Pay" }, timoutMs: 2000 },
        },
      ]),
    /verifyAfter unknown field: timoutMs/u,
  );
});

test("a mapped tour retains its execution restriction through validation", () => {
  const step = { kind: "tour", mappedStopsOnly: true };
  assert.deepEqual(validateRecipeSteps([step]), [step]);
});

test("device steps use the same structural contract in YAML, programmatic and wire inputs", () => {
  for (const step of [
    { kind: "permission", action: "grant", permission: "camear" },
    { kind: "app", action: "open", app: 1 },
    { kind: "network", action: "dump", include: "everything" },
    { kind: "device", action: ["unlock"] },
    { kind: "audio-record", file: "demo.wav", durationMs: 250 },
  ]) {
    assert.equal(recipeStepSchema.safeParse(step).success, false);
    assert.throws(() => validateRecipeSteps([step]), /step 1:/u);
    const yaml = `schemaVersion: 1\nid: demo\nname: Demo\nsteps:\n  - ${JSON.stringify(step)}\n`;
    assert.throws(() => parseRecipeYaml(yaml), /step 1:/u);
  }
});

test("device execution constraints still apply after structural validation", () => {
  for (const [step, error] of [
    [{ kind: "app", action: "install", app: "demo" }, /local APK artifact/u],
    [{ kind: "location", latitude: 91, longitude: 0 }, /out of range/u],
    [{ kind: "media-check", file: "demo", media: "audio", minBytes: 1.2 }, /positive integer/u],
    [{ kind: "alert", action: "wait", timeoutMs: -1 }, /timeoutMs/u],
    [{ kind: "network", action: "dump", limit: 1001 }, /network.limit/u],
  ] as const) {
    assert.equal(recipeStepSchema.safeParse(step).success, true);
    assert.throws(() => validateRecipeSteps([step]), error);
    const yaml = `schemaVersion: 1\nid: demo\nname: Demo\nsteps:\n  - ${JSON.stringify(step)}\n`;
    assert.throws(() => parseRecipeYaml(yaml), error);
  }
});

test("campaign normalization preserves dependencies and rejects unknown nested keys before defaults", () => {
  const step = {
    kind: "sleep",
    ms: 10,
    check: {
      id: "checkout",
      title: " Confirm purchase ",
      recovery: { groupId: " cart ", recipeId: " recover " },
      transitionDependencies: [
        {
          connectionId: " done ",
          originScreenId: " cart ",
          destination: { kind: "screen", screenId: " receipt " },
        },
      ],
    },
  };
  assert.deepEqual(validateRecipeSteps([step])[0]?.check, {
    id: "checkout",
    title: "Confirm purchase",
    recovery: { groupId: "cart", recipeId: "recover" },
    transitionDependencies: [
      {
        connectionId: "done",
        originScreenId: "cart",
        destination: { kind: "screen", screenId: "receipt" },
      },
    ],
  });
  const misspelled = {
    ...step,
    check: { ...step.check, recovery: { groupId: "cart", receipeId: "recover" } },
  };
  assert.throws(
    () => validateRecipeSteps([misspelled]),
    /check\.recovery unknown field: receipeId/u,
  );
});

test("a recipe pause does not accept App Map binding metadata", () => {
  const yaml = `schemaVersion: 1
id: checkout
name: Checkout
steps:
  - kind: pause
    message: Open the cart
    status: resolved
`;
  assert.throws(() => parseRecipeYaml(yaml), /step 1: unknown field: status/u);
});

test("invalid SMS checkpoint fields cannot surface private values in diagnostics", () => {
  assert.throws(
    () =>
      validateRecipeSteps([
        {
          kind: "pause",
          message: "Verify",
          reason: "verification",
          verificationPhone: "lab-west",
          labSms: { fieldLabel: "Test code", "123456": true },
          verifyAfter: { target: { label: "Account home" } },
        },
      ]),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /phone alias/);
      assert.doesNotMatch(error.message, /123456/);
      return true;
    },
  );
});
