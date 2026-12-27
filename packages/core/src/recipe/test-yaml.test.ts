import assert from "node:assert/strict";
import test from "node:test";
import { parseTestYaml, stepsFromYaml, testToYaml, TestYamlError } from "./test-yaml.js";

test("a test file is name, website, and plain steps", () => {
  const parsed = parseTestYaml(`
name: Create an API key
url: https://shop.example/settings
steps:
  - Open the API keys page
  - do: Create a new API key
  - check: The new key is listed
`);
  assert.deepEqual(parsed, {
    name: "Create an API key",
    url: "https://shop.example/settings",
    steps: [
      { kind: "instruction", intent: "Open the API keys page" },
      { kind: "instruction", intent: "Create a new API key" },
      { kind: "validation", intent: "The new key is listed" },
    ],
  });
});

test("mistakes name the field to fix", () => {
  const rejects = (source: string, pattern: RegExp) =>
    assert.throws(
      () => parseTestYaml(source),
      (error) => error instanceof TestYamlError && pattern.test(error.message),
    );
  rejects("steps: [a]\napp: shop", /`name`/);
  rejects("name: x\nsteps: [a]", /app.*url/);
  rejects("name: x\napp: shop\nsteps: []", /at least one step/);
  rejects("name: x\napp: shop\nsteps: [{ verify: y }]", /Step 1/);
  rejects("name: x\napp: shop\nsteps: [a]\ndevice: ios", /Unknown field `device`/);
  rejects("name: x\nurl: shop.example\nsteps: [a]", /http/);
});

test("editing the file keeps recorded steps whose words did not change", () => {
  const recorded = {
    id: "s1",
    kind: "instruction",
    intent: "Open the API keys page",
    binding: { status: "resolved", kind: "connections", connectionIds: ["c1"] },
  } as never;
  const steps = stepsFromYaml(
    "t",
    [
      { kind: "instruction", intent: "Open the API keys page" },
      { kind: "validation", intent: "The key is listed" },
    ],
    [recorded],
  );
  assert.equal(steps[0], recorded);
  assert.equal(steps[1]!.binding.status, "unresolved");
  assert.equal((steps[1]!.binding as { fromText?: boolean }).fromText, true);
});

test("editing unrelated steps preserves saved paths on steps whose words did not change", () => {
  const cache = {
    schemaVersion: 2,
    steps: [{ kind: "tap", target: { label: "Cart" } }],
    runId: "run-1",
    savedAt: 1,
    targetKind: "browser",
    resolution: [{ strategy: "label", key: "Cart" }],
    verification: { runOutcome: "passed" },
  };
  const saved = {
    id: "s1",
    kind: "instruction",
    intent: "Open the API keys page",
    binding: { status: "unresolved", reason: "x", fromText: true, cache },
  } as never;
  const other = {
    id: "s2",
    kind: "instruction",
    intent: "Create a key",
    binding: { status: "unresolved", reason: "x", fromText: true },
  } as never;
  const steps = stepsFromYaml(
    "t",
    [
      { kind: "instruction", intent: "Open the API keys page" },
      { kind: "instruction", intent: "Create a key with a new name" },
    ],
    [saved, other],
  );
  // The unchanged step is reused verbatim, saved path and all; the edited one
  // runs from its new words without the old step's work.
  assert.equal(steps[0], saved);
  assert.deepEqual((steps[0] as { binding?: { cache?: unknown } }).binding?.cache, cache);
  assert.equal((steps[1]!.binding as { cache?: unknown }).cache, undefined);
});

test("a saved Test round-trips through its file", () => {
  const yaml = testToYaml(
    {
      name: "Checkout",
      startUrl: "https://shop.example/",
      steps: [
        {
          id: "a",
          kind: "instruction",
          intent: "Add a shirt",
          binding: { status: "unresolved", reason: "x" },
        },
        {
          id: "b",
          kind: "validation",
          intent: "The cart shows 1 item",
          binding: { status: "unresolved", reason: "x" },
        },
      ],
    } as never,
    "shop.example",
    "checkout",
  );
  assert.deepEqual(parseTestYaml(yaml), {
    name: "Checkout",
    id: "checkout",
    url: "https://shop.example/",
    steps: [
      { kind: "instruction", intent: "Add a shirt" },
      { kind: "validation", intent: "The cart shows 1 item" },
    ],
  });
});

test("network stubs round-trip through a test file", () => {
  const yaml = testToYaml(
    {
      name: "Empty cart",
      startUrl: "https://shop.example/cart",
      stubs: [
        {
          url: "**/api/cart/items",
          method: "GET",
          status: 200,
          json: [],
        },
        {
          url: "**/api/payment",
          method: "POST",
          status: 500,
          json: { error: "payment_unavailable" },
          delayMs: 25,
        },
      ],
      steps: [
        {
          id: "a",
          kind: "instruction",
          intent: "Open the cart",
          binding: { status: "unresolved", reason: "x" },
        },
      ],
    } as never,
    "shop.example",
    "empty-cart",
  );
  assert.match(yaml, /stubs:\n {2}- url: "\*\*\/api\/cart\/items"/u);
  const parsed = parseTestYaml(yaml);
  assert.equal(parsed.stubs?.length, 2);
  assert.deepEqual(parsed.stubs?.[1], {
    url: "**/api/payment",
    method: "POST",
    status: 500,
    json: { error: "payment_unavailable" },
    delayMs: 25,
  });
});

test("network stub validation names static-value mistakes", () => {
  assert.throws(
    () =>
      parseTestYaml(`name: x
url: https://shop.example
stubs:
  - url: "**/api/session"
    json:
      token: "{{session_token}}"
steps: [Open the cart]
`),
    /static.*interpolation|interpolation.*static/u,
  );
  assert.throws(
    () =>
      parseTestYaml(`name: x
url: https://shop.example
stubs:
  - url: "**/api/a"
  - url: "**/api/a"
steps: [Open the cart]
`),
    /duplicates an earlier stub matcher/u,
  );
});

for (const kind of ["decision", "loop", "manual", "module"]) {
  test(`YAML cannot flatten or replace a ${kind} step`, () => {
    const action = { kind: "instruction", intent: "Sign out" };
    const steps = [
      {
        kind,
        intent: "Account access",
        thenSteps: [action],
        elseSteps: [{ ...action, intent: "Sign in" }],
        steps: [action],
      },
    ] as never;
    assert.throws(() => testToYaml({ name: "Access", steps } as never, "Accounts"), TestYamlError);
    assert.throws(
      () => stepsFromYaml("access", [{ kind: "instruction", intent: "Sign out" }], steps),
      TestYamlError,
    );
  });
}

test("recorded checks stay bound to the exact local step or fail before replacement", () => {
  const steps = ["one", "two"].map((id) => ({
    id,
    kind: "validation",
    intent: "Done",
    binding: { status: "resolved", kind: "connections", connectionIds: [id] },
  })) as never;
  const yaml = testToYaml(
    { name: "Order", steps, startUrl: "https://shop.example" } as never,
    "Shop",
    "order",
  );
  const parsed = parseTestYaml(yaml);
  assert.equal(parsed.app, "Shop");
  assert.equal(parsed.url, "https://shop.example");
  assert.throws(() => stepsFromYaml("order", parsed.steps), /original recording/);
  assert.throws(
    () => stepsFromYaml("order", [parsed.steps[0]!, parsed.steps[0]!], steps),
    /original recording/,
  );
  assert.throws(
    () => stepsFromYaml("order", [{ ...parsed.steps[0]!, intent: "Changed" }], steps),
    /original recording/,
  );
  assert.deepEqual(stepsFromYaml("order", parsed.steps.reverse(), steps), [steps[1], steps[0]]);
});

const localFile = `name: Train reservation
mode: local
url: http://localhost:4173/
steps:
  - Click "Reserve seats"
  - check: '"Booking confirmed" is visible'
`;

test("a local file round-trips without a recording, cache or model", () => {
  const file = parseTestYaml(localFile);
  const steps = stepsFromYaml("booking", file.steps);
  assert.equal(steps.length, 2);
  assert.ok(
    steps.every((step) => step.binding.status === "unresolved" && step.binding.localBrowser),
  );
  const exported = testToYaml({ name: file.name, startUrl: file.url, steps } as never, "booking");
  assert.deepEqual(parseTestYaml(exported), file);
  assert.deepEqual(stepsFromYaml("booking", parseTestYaml(exported).steps, steps), steps);
  assert.doesNotMatch(exported, /recorded:|app:|cache:/u);
  assert.throws(
    () =>
      stepsFromYaml("booking", file.steps, [
        {
          ...steps[0],
          binding: { status: "resolved", kind: "connections", connectionIds: ["c1"] },
        } as never,
      ]),
    /new ID/u,
  );
});

test("local files reject anything that would require guessing or a model", () => {
  for (const [before, after, issue] of [
    ["mode: local", "mode: auto", /mode/u],
    ["url: http://localhost:4173/", "app: rail", /url/u],
    ["http://localhost:4173/", "https://localhost:bad/", /url/u],
    ["http://localhost:4173/", "http://user:pass@localhost/", /credentials/u],
    ['Click "Reserve seats"', "Book the train", /Step 1/u],
    ['Click "Reserve seats"', 'Type "abc" into "Password"', /secret reference/u],
    ['Click "Reserve seats"', 'do: Click "Reserve seats"\n    recorded: x', /Step 1/u],
    ["check: '\"Booking confirmed\" is visible'", 'check: Click "Remove"', /Step 2/u],
  ] as const)
    assert.throws(() => parseTestYaml(localFile.replace(before, after)), issue);
});
