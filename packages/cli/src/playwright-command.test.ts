import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildRunVerdict, readCompletedPersistedRun } from "@relay/core";
import { runCli } from "./index.js";

async function invoke(directory: string, ...args: string[]) {
  let output = "";
  let log = "";
  const streams = {
    stdout: new Writable({
      write(chunk, _, done) {
        output += chunk.toString();
        done();
      },
    }),
    stderr: new Writable({
      write(chunk, _, done) {
        log += chunk.toString();
        done();
      },
    }),
  };
  const code = await runCli(["playwright", "run", "--json", ...args], {
    streams,
    env: {
      ...process.env,
      RELAY_CALLER_CWD: directory,
      RELAY_RUNS_DIR: join(directory, "runs"),
      PW_TEST_REPORTER: undefined,
      PLAYWRIGHT_HTML_OPEN: "never",
    },
  });
  return { code, log, envelope: JSON.parse(output) };
}

test("runs an installed Playwright suite with original fixtures, reporters, retries and projects", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "relay-playwright-suite-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await symlink(
    fileURLToPath(new URL("../node_modules", import.meta.url)),
    join(directory, "node_modules"),
    "junction",
  );
  await writeFile(
    join(directory, "playwright.config.cjs"),
    `
    module.exports = {
      workers: 1, retries: 1, projects: [{name: "shop"}, {name: "other"}],
      reporter: [["list"], ["json", {outputFile:"original-report.json"}]],
    };
  `,
  );
  const source = `
    const { test: base, expect } = require("@playwright/test");
    const test = base.extend({ value: async ({}, use) => use(42) });
    test.beforeEach(async ({ value }) => expect(value).toBe(42));
    test("retry the fixture", async ({ value }, info) => {
      await test.step("calculate answer", async () => expect(value + info.retry).toBe(43));
      await info.attach("answer", { contentType:"image/png", body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64") });
    });
    test.skip("not implemented", () => {});
    test("broken", async () => expect(1).toBe(2));
    test("passed", async () => expect(2).toBe(2));
  `;
  const spec = join(directory, "shop.spec.cjs");
  await writeFile(spec, source);
  const result = await invoke(
    directory,
    "--project",
    "store",
    "--commit",
    "1234567",
    "--build-id",
    "preview-82",
    "--output",
    "report/results.json",
    "--junit",
    "report/junit.xml",
    "--export",
    "report/evidence",
    "--",
    "--project=shop",
  );
  assert.equal(result.code, 1, result.log + JSON.stringify(result.envelope));
  const runs = result.envelope.result.runs;
  assert.equal(runs.length, 4);
  const report = JSON.parse(await readFile(join(directory, "report", "results.json"), "utf8"));
  assert.equal(report.kind, "relay-ci");
  assert.equal(report.sourceRevision.buildId, "preview-82");
  assert.deepEqual(report.totals, {
    total: 4,
    failed: 1,
    passed: 2,
    skipped: 1,
    cancelled: 0,
    blocked: 0,
  });
  assert.deepEqual(report.investigations, result.envelope.result.investigations);
  assert.equal(report.investigations.length, 2);
  const repeats = report.investigations.flatMap(
    (item: { cases: { repeat: { outcome: string } }[] }) =>
      item.cases.map((entry) => entry.repeat.outcome),
  );
  assert.deepEqual(repeats.sort(), ["matched", "passed"]);
  const junit = await readFile(join(directory, "report", "junit.xml"), "utf8");
  assert.match(junit, /tests="4" failures="1" errors="0" skipped="1"/u);
  assert.deepEqual(runs.map((run: { outcome: string }) => run.outcome).sort(), [
    "expected",
    "flaky",
    "skipped",
    "unexpected",
  ]);
  assert.equal(
    JSON.parse(await readFile(join(directory, "original-report.json"), "utf8")).stats.flaky,
    1,
  );
  assert.equal(await readFile(spec, "utf8"), source);
  const observed: string[] = [];
  for (const entry of runs) {
    const run = await readCompletedPersistedRun(join(directory, "runs", entry.id));
    assert.ok(run);
    assert.match(run.action, /^playwright:[a-f0-9]{32}:[a-f0-9]{32}$/u);
    assert.equal(run.projectId, "store");
    assert.equal(run.sourceRevision?.sha, "1234567");
    assert.equal(run.serial, "shop");
    const verdict = buildRunVerdict(run);
    observed.push(verdict.status);
    if (entry.outcome === "flaky") {
      const evidence = join(directory, "report", "evidence", entry.id);
      const trace = JSON.parse(await readFile(join(evidence, "trace-pack.json"), "utf8"));
      assert.equal(trace.tracePack.source.runId, entry.id);
      const page = await readFile(join(evidence, "walkthrough.html"), "utf8");
      assert.match(page, /Attempt 1 · failed/u);
      assert.match(page, /Attempt 2 · passed/u);
      assert.match(page, /data:image\/png;base64,iVBOR/u);
      assert.doesNotMatch(page, /<script/iu);
      assert.equal(run.attempts, 2);
      assert.equal(run.frames.length, 1);
      assert.equal(run.evidence?.channels.screenshot.status, "captured");
      assert.equal(run.frames[0]!.width, 1);
      assert.ok(run.steps.some((step) => step.attempt === 1 && step.status === "error"));
      assert.ok(verdict.steps.some((step) => step.title === "calculate answer"));
      assert.ok(!verdict.steps.some((step) => step.status === "failed"));
    }
    if (entry.outcome === "unexpected") assert.match(verdict.reason ?? "", /Expected/u);
  }
  assert.deepEqual(observed.sort(), ["blocked", "failed", "passed", "passed"]);
  const success = await invoke(directory, "--", "--project=shop", "--grep=passed");
  assert.equal(success.code, 0, success.log);
  assert.equal(success.envelope.result.runs.length, 1);
  const retry = await invoke(
    directory,
    "--reproduce-failures",
    "--",
    "--project=shop",
    "--grep=retry the fixture",
  );
  assert.equal(retry.code, 1, retry.log);
  assert.equal(retry.envelope.result.runs[0].outcome, "flaky");
  assert.equal(retry.envelope.result.totals.failed, 1);
  assert.equal(retry.envelope.result.investigations[0].cases[0].repeat.outcome, "passed");
  const conflict = await invoke(directory, "--reproduce-failures", "--", "--retries=0");
  assert.equal(conflict.code, 2);
});

test("rejects bad parameters and missing local Playwright without installing anything", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "relay-playwright-empty-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const argv of [[], ["--", "--list"], ["--server", "https://example.org"], ["--ui"]]) {
    const result = await invoke(dir, ...argv);
    assert.equal(result.code, 2);
    assert.equal(result.envelope.ok, false);
  }
});
