import assert from "node:assert/strict";
import test from "node:test";
import { recipeStepSchema } from "../recipe/recipe-step-schema.js";
import {
  localBrowserStepForIntent,
  localBrowserSteps,
  parseLocalBrowserStep,
} from "./local-browser-step.js";

test("quoted website commands parse as concrete actions and checks", () => {
  for (const [line, expected] of [
    ['Click "Pay now"', { kind: "tap", target: { label: "Pay now" }, browserExact: true }],
    ['hover "Prices"', { kind: "hover", target: { label: "Prices" } }],
    ['Press "ArrowDown"', { kind: "press-key", key: "arrowdown" }],
    [
      'Type "A  B" into "Name"',
      { kind: "type", target: { label: "Name" }, text: "A  B", mode: "replace" },
    ],
    [
      'Select "São Paulo" from "City"',
      { kind: "select", target: { label: "City" }, option: "São Paulo" },
    ],
    [
      'Check "Paid" is visible',
      {
        kind: "expect",
        target: { text: "Paid" },
        condition: "visible",
        timeoutMs: 10000,
        browserExact: true,
      },
    ],
    [
      '"Paid" is visible within 250ms',
      {
        kind: "expect",
        target: { text: "Paid" },
        condition: "visible",
        timeoutMs: 250,
        browserExact: true,
      },
    ],
  ] as const) {
    const step = parseLocalBrowserStep(line);
    assert.deepEqual(step, expected);
    assert.deepEqual(recipeStepSchema.parse(step), expected);
  }
});

test("quoted values are decoded once and command words inside them stay literal", () => {
  const intent = String.raw`Type "order \"A\". Then click \"Add\"" into "Notes"`;
  assert.deepEqual(parseLocalBrowserStep(intent), {
    kind: "type",
    target: { label: "Notes" },
    text: 'order "A". Then click "Add"',
    mode: "replace",
  });
  assert.deepEqual(localBrowserSteps(intent + '\r\n\r\n  Check "OK" is visible'), [
    { kind: "instruction", intent },
    { kind: "validation", intent: 'Check "OK" is visible' },
  ]);
  assert.equal(localBrowserSteps('Click "Add"\nCheck the cart'), undefined);
});

test("unsupported or partial descriptions cannot become local actions", () => {
  for (const line of [
    "Click Pay",
    'Click ""',
    'Click "Pay" twice',
    'Click "Pay" then click "Decline"',
    'Click "Sign in" if visible',
    'Press "Control+V"',
    'Type "{{password}}" into "Name"',
    'Type "secret:signin.password" into "Name"',
    'Type "A" from "B"',
    'Hover "broken',
    'Check "Paid" is not visible',
    'Check "Paid" is visible within 0ms',
    'Check "Paid" is visible within 900001ms',
    'Click "\\n"',
    'Click "\\xZZ"',
    'Click "' + "a".repeat(2000) + '"',
  ])
    assert.equal(parseLocalBrowserStep(line), undefined, line);
  assert.equal(localBrowserStepForIntent("validation", 'Click "Delete"'), undefined);
  assert.equal(localBrowserStepForIntent("instruction", '"Success" is visible'), undefined);
});
