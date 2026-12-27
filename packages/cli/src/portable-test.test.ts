import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test from "node:test";
import { parseTestYaml, stepsFromYaml } from "@relay/core";
import type { RecipeStep } from "@relay/protocol";
import { parseCli } from "./config.js";
import { ExitCode } from "./errors.js";
import { runCli } from "./index.js";
import { exportPortableTest } from "./portable-test.js";

const target = {
  id: "local-browser",
  kind: "browser",
  browser: { startUrl: "https://rail.test/book" },
};

// The browser recorder stores even explicit checks as connection-backed
// instructions. Only the recorded recipe says what was actually executed.
function recordedMap(
  steps: RecipeStep[] = [
    { kind: "tap", target: { label: "Reserve seats" } },
    {
      kind: "expect",
      condition: "visible",
      target: { text: "Booking confirmed" },
      timeoutMs: 10000,
    },
  ],
) {
  const take = { takeId: "local-take", takeRevision: 4 };
  const connections = steps.map((command, i) => ({
    id: "connection-" + i,
    state: "ready",
    fromScreenId: "screen-" + i,
    destination: { kind: "screen", screenId: "screen-" + (i + 1) },
    actions: [
      {
        kind: "recorded",
        ...take,
        steps: [{ id: "local-action-" + i, ...command }],
      },
    ],
    recordingSource: {
      ...take,
      frames: [{ role: "before", evidenceId: "frame-" + i }],
    },
  }));
  return {
    id: "rail",
    name: "Rail",
    screenVariants: {
      start: {
        screenId: "screen-0",
        evidenceIds: ["frame-0"],
        targetProfile: { targetId: target.id, platform: "browser" },
      },
    },
    connections: Object.fromEntries(connections.map((c) => [c.id, c])),
    tests: {
      checkout: {
        id: "checkout",
        name: "Checkout",
        kind: "scenario",
        capture: { mode: "final-screen" },
        steps: connections.map((connection) => ({
          kind: "instruction",
          capture: true,
          intent: "Sensitive old caption",
          binding: { status: "resolved", kind: "connections", connectionIds: [connection.id] },
        })),
      },
    },
  };
}

function fixture(map = recordedMap()) {
  return async (id: string) => {
    if (id === "app-map.list") return { appMaps: [map] };
    if (id === "target.list") return { targets: [target] };
    throw new Error("unexpected " + id);
  };
}

async function show(argv: string[], map = recordedMap()) {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const code = await runCli(["show", "Checkout", ...argv], {
    streams: { stdout, stderr },
    env: {},
    registerSignalHandlers: false,
    createClient: () => ({ invoke: fixture(map), events: async () => {} }),
    ensureOutcomeServer: async () => ({ status: "reused" }) as never,
  });
  return { code, out: stdout.read()?.toString() ?? "", error: stderr.read()?.toString() ?? "" };
}

test("show --portable outputs a separate test that can be applied in an empty workspace", async () => {
  const result = await show(["--portable", "--app", "Rail"]);
  assert.equal(result.code, ExitCode.success, result.error);
  assert.doesNotMatch(result.out, /Sensitive old caption|local-|frame-|recorded|connection-/u);
  const parsed = parseTestYaml(result.out);
  assert.equal(parsed.url, target.browser.startUrl);
  assert.equal(parsed.mode, "local");
  assert.match(parsed.id!, /^portable-/u);
  assert.deepEqual(
    stepsFromYaml(parsed.id!, parsed.steps).map((step) => [
      step.kind,
      step.intent,
      step.binding.status === "unresolved" && step.binding.localBrowser,
    ]),
    [
      ["instruction", 'Click "Reserve seats"', true],
      ["validation", '"Booking confirmed" is visible', true],
    ],
  );
  const override = await show(["--portable", "--url", "http://localhost:4173", "--json"]);
  const changed = parseTestYaml(JSON.parse(override.out).result.yaml);
  assert.equal(changed.id, parsed.id);
  assert.equal(changed.url, "http://localhost:4173/");
  assert.equal((await show(["--url", "http://localhost:4173"])).code, ExitCode.usage);
  assert.throws(() => parseCli(["run", "Checkout", "--portable"], {}), /only valid on relay show/u);
});

test("export preserves exact labels, keyboard actions and check timeouts", async () => {
  const map = recordedMap([
    { kind: "hover", target: { label: 'Open "menu"' } },
    { kind: "press-key", key: "enter" },
    { kind: "expect", condition: "visible", target: { text: "Total: $22" }, timeoutMs: 1250 },
  ]);
  const { yaml } = await exportPortableTest(fixture(map), "checkout");
  assert.deepEqual(
    parseTestYaml(yaml).steps.map((step) => step.intent),
    ['Hover "Open \\"menu\\""', 'Press "Enter"', '"Total: $22" is visible within 1250ms'],
  );
});

test("export stops before emitting any private, approximate or partial test", async () => {
  const blocked: RecipeStep[] = [
    { kind: "tap", target: { point: { x: 10, y: 22 } } },
    { kind: "tap", target: { label: "Ok", identifier: "restricted" } },
    { kind: "tap", target: { label: "Ok" }, optional: true },
    {
      kind: "tap",
      target: { label: "Ok" },
      when: { condition: "present", target: { text: "Yes" } },
    },
    { kind: "press-key", key: "enter", modifiers: ["shift"] },
    { kind: "expect", target: { text: "Done" }, condition: "gone" },
    { kind: "tap", target: { label: "Bearer never-show-this" } },
    { kind: "type", text: "never-show-this", target: { label: "Field" } },
  ];
  for (const step of blocked) {
    const result = await show(
      ["--portable"],
      recordedMap([{ kind: "press-key", key: "tab" }, step]),
    );
    assert.equal(result.code, ExitCode.usage);
    assert.equal(result.out, "");
    assert.match(result.error, /Step 2/u);
    assert.doesNotMatch(result.error, /never-show-this/u);
  }
  for (const url of [
    "https://secret@rail.test/",
    "https://rail.test/?token=secret",
    "https://rail.test/#secret",
  ]) {
    await assert.rejects(
      exportPortableTest(fixture(), "Checkout", undefined, url),
      /Provide --url/u,
    );
  }
  const map = recordedMap();
  map.screenVariants.start.evidenceIds = ["unrelated"];
  await assert.rejects(exportPortableTest(fixture(map), "Checkout"), /single recorded browser/u);
});
