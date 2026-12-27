import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdir, mkdtemp, readFile, rm, writeFile, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fingerprint, runnerVersion, sha, treeDigest } from "./fleet-plan.js";
import { investigateFleet } from "./fleet-investigate.js";
import { proposeRepair, verifyRepair } from "./repair.js";
import { stageRepair } from "./repair-stage.js";

const file = "tests/launch.e2e.ts";
const contents = `test("Private case", async ({ screen }) => {
  await screen.getByTestId("Private").tap();
  await expect(screen.getByText("Done", { exact: true })).toBeVisible();
});
`;
const id = (n: number) => sha("case" + n);
type Outcome =
  | "passed"
  | "selector"
  | "assertion"
  | "retry"
  | "cleanup"
  | "omitted"
  | "different"
  | "plain";
function result(index: number, outcome: Outcome, run: string) {
  const failed = outcome === "assertion" || outcome === "selector" || outcome === "plain";
  const status = failed ? "failed" : "passed";
  const selector = outcome === "selector";
  const source = { file, column: 3, line: selector ? 2 : 3 };
  const error = failed
    ? {
        category: "test",
        code: selector ? "LOCATOR_NOT_FOUND" : "ASSERTION_FAILED",
        message: "Private secret",
        source,
        phase: "body",
        details: selector
          ? { locator: 'getByTestId("Private")', testId: "Private", waitedMs: 1500 }
          : { locator: 'getByText("Done")', observed: "Private value", expected: "Done" },
      }
    : undefined;
  const tap = {
    index: 0,
    status: selector ? "failed" : "passed",
    api: "locator.tap",
    kind: "locator",
    label: selector ? 'getByTestId("Private")' : 'getByTestId("Start")',
    source: { ...source, line: 2 },
    error: selector ? error : undefined,
  };
  const check = {
    index: 1,
    status,
    api: outcome === "different" ? "expect.toBeHidden" : "expect.toBeVisible",
    kind: "assertion",
    source,
    label: 'getByText("Done")',
    error,
  };
  const attempt = {
    id: run + index,
    status,
    durationMs: 1,
    cleanup: outcome === "cleanup" ? "incomplete" : "complete",
    error,
    secondaryErrors: [],
    steps: outcome === "plain" ? [] : selector || outcome === "omitted" ? [tap] : [tap, check],
  };
  return {
    id: id(index),
    kind: "test",
    titlePath: ["Private case"],
    testId: "Private",
    platform: "macos",
    file,
    source: { file, line: 1, column: 1 },
    targetId: "macOS",
    selected: true,
    status,
    attempts: outcome === "retry" ? [attempt, attempt] : [attempt],
  };
}

async function seal(
  root: string,
  name: string,
  outcomes: Outcome[],
  options: {
    createdAt?: number;
    project?: string;
    build?: string;
    duplicate?: boolean;
    late?: boolean;
  } = {},
) {
  const run = join(root, name);
  const write = (file: string, value: unknown) => writeFile(join(run, file), JSON.stringify(value));
  await mkdir(run);
  const createdAt = options.createdAt ?? 1000;
  const plan = {
    version: 1,
    runner: runnerVersion,
    target: "macOS",
    projectDigest: options.project ? await treeDigest(options.project, true) : sha("test"),
    artifactDigest: sha(options.build ?? "same"),
    inventoryDigest: sha("inventory"),
    createdAt,
    deadline: createdAt + 100,
    machines: 2,
    shards: outcomes.map((_, index) => ({ ids: [id(index)], index: index + 1, estimateMs: 10 })),
  };
  const digest = fingerprint(plan);
  await write("plan.json", { plan, digest });
  for (const [i, outcome] of outcomes.entries()) {
    const index = i + 1;
    const dir = "shard-" + index + "/";
    const owner = {
      planDigest: digest,
      slot: (i % 2) + 1,
      startedAt: createdAt,
      artifactDirectory: ".relay/fleet-worker",
    };
    const test = result(i, outcome, name);
    const exitCode = test.status === "passed" ? 0 : 1;
    const doc = {
      schemaVersion: "report-1",
      run: {
        id: name + (options.duplicate ? 0 : index),
        errors: [],
        runner: { name: "e2e", version: runnerVersion },
        shard: { index, total: outcomes.length },
        startedAt: new Date(createdAt).toISOString(),
        finishedAt: new Date(createdAt + 10).toISOString(),
        targets: [{ id: "macOS" }],
        exitCode,
        status: test.status,
        results: [test],
      },
    };
    await mkdir(join(run, dir));
    await write(dir + "owner.json", owner);
    await write(dir + "report.json", doc);
    await write(dir + "result.json", {
      ...owner,
      finishedAt: createdAt + (options.late ? 110 : 10),
      sha256: fingerprint(doc),
      exitCode,
    });
  }
  return run;
}

async function fixture(body: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "relay-findings-"));
  try {
    await body(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("group matching failures across slots without exposing source values or trusting summaries", () =>
  fixture(async (root) => {
    const previous = await seal(
      root,
      "old",
      ["passed", "selector", "selector", "passed", "passed"],
      { createdAt: 0, build: "old" },
    );
    const run = await seal(root, "now", ["selector", "selector", "assertion", "cleanup", "retry"]);
    await writeFile(join(run, "summary.json"), '{"status":"passed"}');
    const visits: number[] = [];
    const report = await investigateFleet(run, previous, (part) => visits.push(part.index));
    assert.equal(report.status, "failed");
    assert.equal(report.affectedCases, 5);
    assert.equal(report.completedCases, 5);
    assert.deepEqual(visits, [1, 2, 3, 4, 5]);
    assert.equal(report.groups.length, 4);
    const [selector] = report.groups;
    assert.equal(selector.kind, "selector");
    assert.deepEqual(selector.shards, [1, 2]);
    assert.deepEqual(
      selector.cases.map((item) => item.history),
      ["new", "recurring"],
    );
    assert.equal(report.groups.find((g) => g.kind === "assertion")?.cases[0].history, "changed");
    assert.ok(
      report.groups.some((g) => g.kind === "cleanup") &&
        report.groups.some((g) => g.kind === "retry"),
    );
    assert.doesNotMatch(JSON.stringify(report), /Private|Done|launch.e2e/);
    assert.equal(await readFile(join(run, "summary.json"), "utf8"), '{"status":"passed"}');
    await assert.rejects(investigateFleet(previous, run), /earlier/);
  }));

test("unverified shards and late evidence remain visible without counting a case twice", () =>
  fixture(async (root) => {
    const run = await seal(root, "missing", ["passed", "passed", "passed", "passed", "passed"], {
      duplicate: true,
    });
    await rm(join(run, "shard-3"), { recursive: true });
    await rm(join(run, "shard-4/result.json"));
    await writeFile(join(run, "shard-5/report.json"), "{}");
    const report = await investigateFleet(run);
    assert.equal(report.status, "incomplete");
    assert.equal(report.completedCases, 0);
    assert.equal(report.totalCases, 5);
    assert.equal(report.affectedCases, 5);
    assert.deepEqual(report.groups.find((g) => g.kind === "invalid")?.shards, [1, 2, 5]);
    assert.deepEqual(report.groups.find((g) => g.kind === "pending")?.shards, [3]);
    assert.deepEqual(report.groups.find((g) => g.kind === "unfinished")?.shards, [4]);
    const late = await investigateFleet(await seal(root, "late", ["selector"], { late: true }));
    assert.equal(late.status, "failed");
    assert.equal(late.affectedCases, 1);
    assert.equal(late.groups.length, 2);
  }));

async function candidate(root: string) {
  const project = join(root, "project");
  await mkdir(join(project, "tests"), { recursive: true });
  await mkdir(join(project, "node_modules"));
  await writeFile(join(project, file), contents);
  const run = await seal(root, "before", ["selector"], { project });
  const input = { run, project, id: id(0), replacement: "Start" };
  const proposal = join(root, "review.json");
  const data = await proposeRepair(input);
  await writeFile(proposal, JSON.stringify(data));
  const out = join(root, "candidate");
  const options = { run, project, proposal, out };
  await stageRepair(options);
  return { input, data, options, after: { run, project: out, proposal } };
}

test("verification requires a new clean run of the exact reviewed tap and each original assertion", () =>
  fixture(async (root) => {
    const { after, options } = await candidate(root);
    assert.equal(await readFile(join(options.project, file), "utf8"), contents);
    const verify = async (name: string, outcome: Outcome, createdAt = 2000, build = "same") =>
      verifyRepair({
        ...after,
        after: await seal(root, name, [outcome], { project: after.project, createdAt, build }),
      });
    assert.equal((await verify("new", "passed")).status, "verified");
    await assert.rejects(verify("old", "passed", 0), /fresh/);
    await assert.rejects(verify("changed", "passed", 2000, "other"), /fresh/);
    await assert.rejects(verify("unchecked", "omitted"), /original check/);
    await assert.rejects(verify("wrong-api", "different"), /original check/);
    await assert.rejects(verify("retry", "retry"), /clean second/);
    await assert.rejects(verify("not-clean", "cleanup"), /clean second/);
    await writeFile(
      join(after.project, file),
      contents.replace('"Private"', '"Start"').replace("Done", "Unchanged"),
    );
    await assert.rejects(verify("weakened", "passed"), /assertions/);
  }));

test("reject overwritten output, tampered evidence, unsafe selectors and symlinks", () =>
  fixture(async (root) => {
    const { options, data, input } = await candidate(root);
    await assert.rejects(stageRepair(options), { code: "EEXIST" });
    await assert.rejects(
      stageRepair({ ...options, out: join(options.project, "inside") }),
      /outside/,
    );
    await assert.rejects(proposeRepair({ ...input, replacement: "Line\nBreak" }), /plain/);
    await assert.rejects(proposeRepair({ ...input, replacement: "Private" }), /different/);
    const quoted = await proposeRepair({ ...input, replacement: '"); throw Error(1); //' });
    assert.equal(quoted.after, '  await screen.getByTestId("\\"); throw Error(1); //").tap();');
    await writeFile(
      options.proposal,
      JSON.stringify({ ...data, after: data.after + ' throw Error("oops")' }),
    );
    await assert.rejects(stageRepair(options), /proposal/);
    const path = join(options.project, file);
    await rm(path);
    await symlink(join(options.out, file), path);
    await assert.rejects(proposeRepair(input), /regular test/);
    await writeFile(join(input.run, "shard-1/report.json"), "{}");
    await assert.rejects(proposeRepair(input), /verified/);
  }));

test("identify an upstream assertion failure even if the runner recorded no steps", () =>
  fixture(async (root) => {
    const report = await investigateFleet(await seal(root, "plain", ["plain"]));
    assert.equal(report.status, "failed");
    assert.equal(report.groups[0].kind, "assertion");
    assert.equal(report.groups[0].cases[0].line, 3);
    assert.equal(report.groups[0].cases[0].step, null);
  }));
