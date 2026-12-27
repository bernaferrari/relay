import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { parseTestYaml, projectObservedRuns } from "@relay/core";
import { journeyAssociationSchema, type AppMap } from "@relay/protocol";
import { coverageGaps } from "./gaps-coverage.js";
import { runCli } from "./index.js";

const gotoBasket = {
  kind: "instruction",
  binding: { status: "resolved", kind: "connections", connectionIds: ["add"] },
};
const check = {
  kind: "validation",
  binding: { status: "unresolved", fromText: true, reason: "Runs from text" },
};
function example(steps: unknown[] = [gotoBasket]) {
  const map = {
    id: "store",
    revision: 12,
    name: "Store",
    screens: Object.fromEntries(
      ["Home", "Basket", "Shipping", "Billing"].map((title) => [
        title,
        { id: title, title, identity: { fingerprint: title } },
      ]),
    ),
    connections: {
      add: {
        state: "ready",
        fromScreenId: "Home",
        destination: { kind: "screen", screenId: "Basket" },
      },
    },
    tests: { order: { id: "order", name: "Checkout", kind: "scenario", steps } },
  } as unknown as AppMap;
  const observed = projectObservedRuns(map, [
    {
      runId: "r1",
      outcome: "passed",
      finishedAt: 20,
      frames: ["Home", "Basket", "Shipping", "Unknown"].map((name, i) => ({
        fingerprint: name,
        titleGuess: name,
        file: i + ".png",
        capturedAt: i,
        stepTitle: "private action",
      })),
    },
  ]);
  return { map, observed };
}

test("visits alone do not prove a check and unknown observations never become draft steps", () => {
  const { map, observed } = example();
  const plan = coverageGaps(map, observed);
  assert.equal(plan.runsScanned, 1);
  assert.deepEqual(plan.testsWithoutChecks, [{ id: "order", name: "Checkout" }]);
  assert.deepEqual(plan.unseen, [{ key: "Billing", title: "Billing" }]);
  assert.equal(plan.paths.find((p) => p.to === "Basket")?.reason, "add-check");
  const missing = plan.paths.find((p) => p.to === "Shipping")!;
  assert.equal(missing.reason, "link-route");
  assert.equal(missing.latestDestinationFrame?.file, "2.png");
  assert.match(missing.draftFile!, /^gap-[a-f0-9]+\.yaml\.draft$/u);
  const unknown = plan.paths.find((p) => p.to === "Unknown")!;
  assert.equal(unknown.reason, "review-screen");
  assert.equal(unknown.draftFile, undefined);
  assert.doesNotMatch(JSON.stringify(plan), /private action/);
  assert.throws(() => coverageGaps(map, { ...observed, appMapId: "another" }), /different app/);
});

test("only an enabled check following a saved landing can remove its path from review", () => {
  for (const [steps, expected] of [
    [[gotoBasket, check], true],
    [
      [
        gotoBasket,
        {
          kind: "validation",
          binding: { status: "resolved", kind: "recipe-step", step: { kind: "screenshot" } },
        },
      ],
      false,
    ],
    [
      [
        gotoBasket,
        {
          kind: "validation",
          binding: {
            status: "resolved",
            kind: "assertion",
            assertion: { kind: "screen", screenId: "Shipping" },
          },
        },
      ],
      false,
    ],
    [
      [
        gotoBasket,
        {
          kind: "validation",
          binding: {
            status: "resolved",
            kind: "assertion",
            assertion: { kind: "screen", screenId: "Basket" },
          },
        },
      ],
      true,
    ],
    [[check, gotoBasket], false],
    [[gotoBasket, { ...check, execution: { status: "disabled" } }], false],
    [[gotoBasket, { kind: "validation", binding: { status: "unresolved" } }], false],
    [
      [
        gotoBasket,
        {
          kind: "decision",
          binding: { status: "resolved", kind: "condition" },
          thenSteps: [check],
        },
      ],
      false,
    ],
    [
      [
        {
          kind: "loop",
          binding: { status: "resolved", kind: "repeat" },
          steps: [gotoBasket, check],
        },
      ],
      true,
    ],
  ] as const) {
    const { map, observed } = example([...steps]);
    const plan = coverageGaps(map, observed);
    assert.equal(!plan.paths.some((p) => p.to === "Basket"), expected);
  }
});

test("relay gaps uses the committed merge-base diff, writes inert review drafts and never mutates Relay", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "relay-gaps-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.test",
        "-c",
        "commit.gpgSign=false",
        "-c",
        "core.hooksPath=/dev/null",
        ...args,
      ],
      { cwd: dir, encoding: "utf8" },
    );
  git("init", "-q");
  git("commit", "-qm", "base", "--allow-empty");
  const base = git("rev-parse", "HEAD").trim();
  await writeFile(join(dir, "BasketView.tsx"), "before");
  await writeFile(join(dir, "unrelated.txt"), "another");
  git("add", ".");
  git("commit", "-qm", "update");
  await writeFile(join(dir, "CheckoutView.tsx"), "untracked");
  const { map, observed } = example();
  const calls: string[] = [];
  async function run(argv: string[]) {
    const stdout = new PassThrough(),
      stderr = new PassThrough();
    let out = "",
      err = "";
    stdout.on("data", (b) => (out += String(b)));
    stderr.on("data", (b) => (err += String(b)));
    const code = await runCli(argv, {
      env: { RELAY_CALLER_CWD: dir },
      registerSignalHandlers: false,
      streams: { stdout, stderr },
      ensureOutcomeServer: async () => ({ status: "reused" }) as never,
      createClient: () => ({
        events: async () => {},
        invoke: async (id, input) => {
          calls.push(id);
          if (id === "app-map.list") return { appMaps: [map] };
          assert.equal(id, "app-map.observed");
          assert.deepEqual(input, { appMapId: "store" });
          return observed;
        },
      }),
    });
    return { code, out, err };
  }
  const args = ["gaps", "Store", "--base", base, "--out", "review", "--json"];
  const run1 = await run(args);
  assert.equal(run1.code, 0, run1.err + run1.out);
  assert.deepEqual(calls, ["app-map.list", "app-map.observed"]);
  const plan = JSON.parse(run1.out).result;
  assert.equal(plan.git.baseSha, base);
  assert.equal(plan.git.headSha, git("rev-parse", "HEAD").trim());
  assert.deepEqual(plan.git.changedFiles, ["BasketView.tsx", "unrelated.txt"]);
  assert.deepEqual(plan.unmatchedFiles, ["unrelated.txt"]);
  assert.equal(plan.proposals.length, 1);
  const proposal = journeyAssociationSchema.parse(plan.proposals[0]);
  assert.equal(proposal.review.status, "proposed");
  assert.equal(proposal.testId, "order");
  assert.deepEqual(proposal.signals.files, ["BasketView.tsx"]);
  const folder = join(dir, "review");
  assert.deepEqual(JSON.parse(await readFile(join(folder, "plan.json"), "utf8")), plan);
  const files = await readdir(folder);
  assert.equal(files.length, 2);
  const file = join(
    folder,
    files.find((name) => name.endsWith(".yaml.draft"))!,
  );
  const yaml = parseTestYaml(await readFile(file, "utf8"));
  assert.equal(yaml.app, map.id);
  assert.equal(yaml.steps.at(-1)?.kind, "validation");
  assert.match(yaml.steps.at(-1)!.intent, /Shipping/);
  await writeFile(file, "reviewed");
  assert.notEqual((await run(args)).code, 0);
  assert.equal(await readFile(file, "utf8"), "reviewed");
  assert.match((await run(["gaps"])).out, /Add a check/);
  assert.equal((await run(["gaps", "--confirm"])).code, 2);
});

test("unrun discovery paths stay at zero visits and a checked route cannot hide a parallel action", () => {
  const { map, observed } = example([gotoBasket, check]);
  map.connections.second = { ...map.connections.add!, id: "second", state: "draft" };
  map.connections.explore = {
    ...map.connections.add!,
    id: "explore",
    state: "draft",
    destination: { kind: "screen", screenId: "Billing" },
  };
  const plan = coverageGaps(map, observed, ["src/billing/settings.ts"]);
  const priority = plan.paths[0]!;
  assert.equal(priority.to, "Billing");
  assert.equal(priority.matchesChange, true);
  assert.equal(priority.visits, 0);
  assert.deepEqual(priority.uncheckedConnectionIds, ["explore"]);
  assert.ok(priority.draftFile);
  const parallel = plan.paths.find((p) => p.to === "Basket")!;
  assert.equal(parallel.visits, 1);
  assert.deepEqual(parallel.uncheckedConnectionIds, ["second"]);
  assert.equal(parallel.draftFile, undefined);
});
