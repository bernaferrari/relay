import assert from "node:assert/strict";
import test from "node:test";
import { appMapScenarioTestStepSchema } from "../app-map/app-map-document-schema.js";
import { operationDefinition } from "../operations.js";
import type { AppMapScenarioTestStep } from "../test/test-intent.js";
import type { RecipeStep } from "../recipes.js";
import { recipeStepSchema } from "./recipe-step-schema.js";
import { isLabSms, isVerificationPhoneAlias, validPhoneCheckpoint } from "./verification-phone.js";

const pause = {
  kind: "pause",
  reason: "verification",
  message: "Check the SMS for this sign-in.",
  verificationPhone: "lab-east",
  resumeLabel: "Continue test",
  timeoutMs: 120_000,
  verifyAfter: { target: { label: "My account" }, condition: "visible", timeoutMs: 15_000 },
} as const satisfies Extract<RecipeStep, { kind: "pause" }>;
const manual = {
  id: "verify",
  kind: "manual",
  intent: "Verify the sign-in",
  binding: { status: "resolved", ...pause },
} as const satisfies AppMapScenarioTestStep;
const request = { appMapId: "checkout", testId: "sign-in", expectedRevision: 7 };
const save = operationDefinition("app-map.test.save").input;
const edit = operationDefinition("app-map.test.edit").input;

test("a saved phone step round-trips through the editor, API edits and executable recipe", () => {
  const step = appMapScenarioTestStepSchema.parse(JSON.parse(JSON.stringify(manual)));
  assert.deepEqual(step, manual);
  const value = {
    ...request,
    test: {
      kind: "scenario",
      intentSchemaVersion: 1,
      name: "Sign in",
      steps: [
        {
          id: "repeat",
          kind: "loop",
          intent: "Repeat sign-in",
          binding: { status: "resolved", kind: "repeat", count: 2 },
          steps: [step],
        },
      ],
    },
  };
  assert.deepEqual(save.parse(value), value);
  const change = {
    ...request,
    edits: [
      { kind: "step.add", step },
      {
        kind: "step.patch",
        stepId: manual.id,
        patch: { binding: { ...manual.binding, verificationPhone: "lab-west" } },
      },
    ],
  };
  assert.deepEqual(edit.parse(change), change);
  assert.equal(validPhoneCheckpoint(pause), true);
  assert.deepEqual(recipeStepSchema.parse(pause), pause);
  const authentication = {
    ...pause,
    reason: "authentication",
    verifyAfter: { target: { identifier: "profile" } },
  };
  assert.deepEqual(recipeStepSchema.parse(authentication), authentication);
  const ordinary = { kind: "pause", message: "Check the layout", reason: "review" };
  assert.deepEqual(recipeStepSchema.parse(ordinary), ordinary);
});

test("phone aliases are public labels, including up to three digits in total", () => {
  for (const alias of ["a", "lab-east", "sim-1-a23", "x".repeat(48)])
    assert.equal(isVerificationPhoneAlias(alias), true);
  for (const alias of [
    null,
    4,
    "",
    "lab east",
    "Lab",
    "lab_1",
    "receivers/phone",
    "lab@example.test",
    "$PHONE",
    "{{phone}}",
    "123456",
    "+1-555-123-456",
    "lab-123456",
    "lab-123-456",
    "sim-1-555-123-456",
    "x".repeat(49),
  ]) {
    assert.equal(isVerificationPhoneAlias(alias), false, String(alias));
  }
});

test("no schema accepts a phone checkpoint without a positive, identifiable sign-in check", () => {
  for (const patch of [
    { verificationPhone: "lab-123-456" },
    { verificationPhone: "{{alias}}" },
    { reason: undefined },
    { reason: "review" },
    { verifyAfter: undefined },
    { verifyAfter: { target: { label: "Sign in" }, condition: "gone" } },
    { verifyAfter: { target: { label: "  " } } },
    { verifyAfter: { target: { role: "button" } } },
    { optional: true },
  ]) {
    const invalid = { ...pause, ...patch };
    const step = { ...manual, binding: { status: "resolved", ...invalid } };
    const description = JSON.stringify(invalid);
    assert.equal(validPhoneCheckpoint(invalid), false, description);
    assert.equal(recipeStepSchema.safeParse(invalid).success, false, description);
    assert.equal(appMapScenarioTestStepSchema.safeParse(step).success, false, description);
    assert.throws(
      () =>
        save.parse({
          ...request,
          test: { kind: "scenario", intentSchemaVersion: 1, name: "Sign in", steps: [step] },
        }),
      description,
    );
    assert.throws(
      () =>
        edit.parse({
          ...request,
          edits: [{ kind: "step.patch", stepId: manual.id, patch: { binding: step.binding } }],
        }),
      description,
    );
  }
});

test("automatic verification preserves only the staging control labels across saves, edits and recipes", () => {
  for (const labSms of [
    { fieldLabel: "Verification code" },
    { fieldLabel: "Código de prueba", submitLabel: "Comprobar" },
    { fieldLabel: "確証コード", submitLabel: "x".repeat(128) },
  ]) {
    const auto = { ...pause, labSms };
    const step = { ...manual, binding: { ...manual.binding, labSms } };
    const change = {
      ...request,
      edits: [{ kind: "step.bind", stepId: manual.id, binding: step.binding }],
    };
    const value = {
      ...request,
      test: { kind: "scenario", intentSchemaVersion: 1, name: "Sign in", steps: [step] },
    };
    assert.equal(isLabSms(labSms), true);
    assert.equal(validPhoneCheckpoint(auto), true);
    assert.deepEqual(appMapScenarioTestStepSchema.parse(step), step);
    assert.deepEqual(recipeStepSchema.parse(auto), auto);
    assert.deepEqual(save.parse(value), value);
    assert.deepEqual(edit.parse(change), change);
  }
});

test("automatic verification rejects arbitrary payloads and ambiguous, dynamic or private labels", () => {
  for (const labSms of [
    null,
    "Code",
    {},
    { submitLabel: "Verify" },
    { fieldLabel: "Code", code: "anything" },
    { fieldLabel: "Code", phoneNumber: "anything" },
    { fieldLabel: "Code", submitLabel: "CODE" },
    { fieldLabel: "Test code", submitLabel: "Test   code" },
    { fieldLabel: "Code", submitLabel: "Ｃｏｄｅ" },
    ...[
      "",
      "  ",
      " Test",
      "123456",
      "Code 123456",
      "Code 123 456",
      "Code １２３ ４５６",
      "＄OTP",
      "Code\ufe0f",
      "{{otp}}",
      "$OTP",
      "secret:otp",
      "a@b.test",
      "\nCode",
      "Test\u200b",
      "x".repeat(129),
    ].flatMap((label) => [{ fieldLabel: label }, { fieldLabel: "Code", submitLabel: label }]),
  ]) {
    assert.equal(isLabSms(labSms), false);
    assert.equal(validPhoneCheckpoint({ ...pause, labSms }), false);
    assert.equal(recipeStepSchema.safeParse({ ...pause, labSms }).success, false);
    const binding = { ...manual.binding, labSms };
    assert.equal(appMapScenarioTestStepSchema.safeParse({ ...manual, binding }).success, false);
    assert.throws(() =>
      edit.parse({ ...request, edits: [{ kind: "step.bind", stepId: manual.id, binding }] }),
    );
  }
});

test("the lab requires a reserved phone and distinct, positive sign-in proof", () => {
  const labSms = { fieldLabel: "Code", submitLabel: "Verify" };
  assert.equal(
    validPhoneCheckpoint({
      ...pause,
      labSms,
      verifyAfter: { target: { ref: "@e21", identifier: "profile" } },
    }),
    true,
  );
  for (const patch of [
    { verificationPhone: undefined },
    { verificationPhone: "" },
    { verifyAfter: undefined },
    { optional: true },
    { reason: "review" },
    { verifyAfter: { target: { label: "My account" }, condition: "gone" } },
    { verifyAfter: { target: { label: "code" } } },
    { verifyAfter: { target: { ref: "@e21" } } },
    { verifyAfter: { target: { text: "Verify" } } },
    { verifyAfter: { target: { label: "{{proof}}" } } },
  ]) {
    const auto = { ...pause, labSms, ...patch };
    assert.equal(validPhoneCheckpoint(auto), false);
    assert.equal(recipeStepSchema.safeParse(auto).success, false);
    const binding = { status: "resolved", ...auto };
    assert.equal(appMapScenarioTestStepSchema.safeParse({ ...manual, binding }).success, false);
    assert.throws(() =>
      edit.parse({ ...request, edits: [{ kind: "step.bind", stepId: manual.id, binding }] }),
    );
  }
});
