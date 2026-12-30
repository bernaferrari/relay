import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test, type TestContext } from "node:test";
import { journeys, routes } from "../packages/e2e/examples/cursor-ide/navigation.js";
import { summarize } from "../packages/e2e/scripts/desktop-benchmark.js";
import { runnerVersion, sha } from "../packages/e2e/src/fleet-plan.js";
import { benchmarkData, exportBenchmark } from "./export-desktop-benchmark.mts";

async function fixture(t: TestContext, planned = 1) {
  const root = await mkdtemp(join(tmpdir(), "benchmark-map-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, "benchmarks", "demo");
  const id = "b".repeat(64);
  const attempt = join(dir, "1", "results", "test-" + id.slice(0, 16), "attempt-1");
  await mkdir(attempt, { recursive: true });
  const environment = {
    build: "3.38.0-pre.10",
    platform: "macOS 27.3.0 arm64",
    initialState: "a".repeat(16),
  };
  const trace = join(attempt, "desktop-trace.json");
  await writeFile(
    trace,
    JSON.stringify({
      version: 1,
      mode: "metadata",
      build: environment.build,
      platform: environment.platform,
      states: [{ id: environment.initialState }],
      extra: "hidden-trace",
    }),
  );
  const time = (n: number) => new Date(1000 + n).toISOString();
  const steps = journeys.saved.steps.flatMap((key, i) => [
    {
      kind: "step",
      api: "test.step",
      index: i * 2,
      label: routes[key].action,
      status: "passed",
      startedAt: time(i * 10),
      durationMs: 10,
    },
    {
      kind: "assertion",
      api: "expect.toBeVisible",
      index: i * 2 + 1,
      parent: i * 2,
      label: "secret-locator",
      status: "passed",
      startedAt: time(i * 10),
      durationMs: 5,
    },
  ]);
  const report = {
    schemaVersion: "report-1",
    run: {
      id: "synthetic-1",
      specVersion: "0.1",
      status: "passed",
      exitCode: 0,
      serialGroups: [],
      errors: [],
      runner: { name: "e2e", version: runnerVersion },
      startedAt: time(0),
      finishedAt: time(25),
      durationMs: 25,
      targets: [{ id: "cursor", platform: "macos", engine: { name: "embedded-desktop" } }],
      results: [
        {
          id,
          kind: "test",
          selected: true,
          targetId: "cursor",
          platform: "macos",
          titlePath: [journeys.saved.title],
          file: "tests/background.e2e.ts",
          repeat: 0,
          status: "passed",
          attempts: [
            {
              index: 0,
              status: "passed",
              durationMs: 20,
              startedAt: time(0),
              steps,
              cleanup: "complete",
              secondaryErrors: [],
              artifacts: [],
            },
          ],
        },
      ],
      summary: {
        discovered: 1,
        selected: 1,
        executed: 1,
        passed: 1,
        failed: 0,
        skipped: 0,
        flaky: 0,
        interrupted: 0,
      },
    },
  };
  const file = join(dir, "1", "report.json");
  const bytes = Buffer.from(JSON.stringify(report));
  await writeFile(file, bytes);
  const samples = [
    {
      status: "passed" as const,
      durationMs: 20,
      environment,
      reportDigest: sha(bytes),
      steps: journeys.saved.steps.map((key) => ({ key, durationMs: 10, passed: true })),
    },
  ];
  const meta = {
    version: 1,
    purpose: "benchmark",
    case: "saved",
    mode: "background",
    runner: runnerVersion,
    digest: "a".repeat(64),
    startedAt: 900,
    samples,
    summary: summarize(samples, planned),
  };
  const save = () => writeFile(join(dir, "summary.json"), JSON.stringify(meta));
  await save();
  return { root, dir, file, trace, environment, meta, save };
}

await test("offline benchmark carries checked environment, mode and progress with no private inputs", async (t) => {
  const { root, environment, meta, save } = await fixture(t, 2);
  await assert.rejects(benchmarkData(["demo"], false, root), /unfinished/);
  const { history, cases, progress } = await benchmarkData(["demo"], true, root);
  assert.deepEqual(progress, { attempted: 1, planned: 2 });
  assert.equal(history[0].launchMode, "background");
  assert.equal(history[0].cases[0].build, environment.build);
  assert.equal(cases[0].initialState, environment.initialState);
  assert.equal(cases[0].platform, environment.platform);
  assert.equal(cases.length, 1);
  assert.doesNotMatch(JSON.stringify(history), /secret-locator|hidden-trace|desktop-window|frame/);
  meta.mode = "foreground";
  await save();
  assert.equal((await benchmarkData(["demo"], true, root)).history[0].launchMode, "standard");
});

await test("combined benchmarks reject mixed helper modes, including legacy runs", async (t) => {
  const { root, dir, meta } = await fixture(t);
  const other = join(root, "benchmarks", "other");
  await cp(dir, other, { recursive: true });
  await writeFile(join(other, "summary.json"), JSON.stringify({ ...meta, helper: "compiled" }));
  await assert.rejects(benchmarkData(["demo", "other"], false, root), /separately/);
  await writeFile(join(other, "summary.json"), JSON.stringify({ ...meta, helper: "unknown" }));
  await assert.rejects(benchmarkData(["other"], false, root), /does not match/);
});

await test("changed reports, measurements, aggregate totals and metadata are rejected", async (t) => {
  const { root, meta, file, trace, save } = await fixture(t);
  const read = () => benchmarkData(["demo"], false, root);
  meta.samples[0].durationMs++;
  await save();
  await assert.rejects(read);
  meta.samples[0].durationMs--;
  meta.summary.passed++;
  await save();
  await assert.rejects(read);
  meta.summary.passed--;
  await save();
  const original = await readFile(file);
  await writeFile(file, Buffer.concat([original, Buffer.from(" ")]));
  await assert.rejects(read);
  await writeFile(file, original);
  await writeFile(trace, "{}");
  await assert.rejects(read);
});

await test("no repeated sources, traversal, duplicate report IDs or symlinked directories", async (t) => {
  const { root, dir } = await fixture(t);
  await assert.rejects(benchmarkData(["demo", "demo"], false, root));
  await assert.rejects(benchmarkData(["../demo"], false, root));
  await cp(dir, join(root, "benchmarks", "copy"), { recursive: true });
  await assert.rejects(benchmarkData(["demo", "copy"], false, root));
  await symlink(dir, join(root, "benchmarks", "link"), "dir");
  await assert.rejects(benchmarkData(["link"], false, root));
});

await test("render a private file from validated reports and refuse to overwrite", async (t) => {
  const { root } = await fixture(t);
  const out = join(root, "test.html");
  const args = ["--benchmark", "demo", "--out", out];
  await exportBenchmark(args, root);
  const contents = await readFile(out, "utf8");
  assert.match(contents, /data-benchmark="1\/1"/);
  assert.match(contents, /"launchMode":"background"/);
  assert.doesNotMatch(contents, /secret-locator|hidden-trace/);
  assert.equal((await stat(out)).mode & 0o777, 0o600);
  await assert.rejects(exportBenchmark(args, root), /EEXIST/);
});
