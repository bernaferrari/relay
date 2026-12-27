/**
 * Exercise the native Playwright entry point with a disposable, offline store.
 * The seeded breakages are expected. No Relay server, model or account required.
 */
import assert from "node:assert/strict";
import "tsx";
import { Writable } from "node:stream";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const { runPlaywrightCommand } = await import("../packages/cli/src/playwright-command.ts");
const fixture = new URL("./fixtures/playwright-store.cjs", import.meta.url);
const deps = fileURLToPath(new URL("../packages/cli/node_modules", import.meta.url));
const root = await mkdtemp(join(tmpdir(), "relay-playwright-acceptance-"));
const spec = join(root, "store.spec.cjs");
const runs = join(root, "runs");

const env = {
  ...process.env,
  RELAY_CALLER_CWD: root,
  RELAY_RUNS_DIR: runs,
  RELAY_WORKSPACE_ROOT: root,
  RELAY_STATE_DIR: join(root, "state"),
  PW_TEST_REPORTER: undefined,
  PWDEBUG: undefined,
  DEBUG: undefined,
  GITHUB_SHA: undefined,
  CI_COMMIT_SHA: undefined,
  PLAYWRIGHT_HTML_OPEN: "never",
};

async function run(expectedExit, ...args) {
  const output = { stdout: "", stderr: "" };
  const collect = (stream) =>
    new Writable({
      write(chunk, _, done) {
        output[stream] += chunk.toString();
        done();
      },
    });
  const code = await runPlaywrightCommand(
    [
      "playwright",
      "run",
      "--name",
      "offline-store",
      "--json",
      "--reproduce-failures",
      "--output",
      "results.json",
      "--junit",
      "junit.xml",
      "--export",
      "evidence",
      "--",
      "--workers=1",
      ...args,
    ],
    { stdout: collect("stdout"), stderr: collect("stderr") },
    env,
  );
  const { result } = JSON.parse(output.stdout);
  assert.equal(code, expectedExit, output.stderr + "\n" + output.stdout);
  assert.ok(result?.runs?.length, output.stderr + "\n" + output.stdout);
  const report = JSON.parse(await readFile(join(root, "results.json"), "utf8"));
  assert.deepEqual(result.investigations, report.investigations);
  assert.equal(report.kind, "relay-ci");
  assert.ok(
    (await readFile(join(root, "junit.xml"), "utf8")).includes(
      'tests="' + result.runs.length + '"',
    ),
  );
  if (expectedExit === 1) {
    assert.deepEqual(report.totals, {
      total: 25,
      passed: 19,
      failed: 3,
      blocked: 3,
      cancelled: 0,
      skipped: 0,
    });
    assert.deepEqual(report.investigations.map((item) => item.kind).sort(), [
      "assertion",
      "authentication",
      "failure",
      "selector",
    ]);
    const auth = report.investigations.find((item) => item.kind === "authentication");
    assert.equal(auth.cases.length, 3);
    assert.ok(auth.cases.every((entry) => entry.repeat?.outcome === "matched"));
    assert.equal(
      report.investigations.find((item) => item.kind === "failure").cases[0].repeat.outcome,
      "passed",
    );
  } else assert.equal(report.investigations.length, 0);
  const saved = [];
  for (const { id } of result.runs) {
    const directory = join(runs, id);
    const run = JSON.parse(await readFile(join(directory, "run.json"), "utf8"));
    assert.equal(JSON.parse(await readFile(join(directory, ".complete"), "utf8")).id, id);
    assert.equal(run.platform, "browser");
    const evidence = join(root, "evidence", id);
    const pack = JSON.parse(await readFile(join(evidence, "trace-pack.json"), "utf8"));
    assert.equal(pack.tracePack.source.runId, id);
    const page = await readFile(join(evidence, "walkthrough.html"), "utf8");
    assert.equal((page.match(/<section>/gu) ?? []).length, run.attempts);
    assert.equal((page.match(/data:image\/png;base64,/gu) ?? []).length, run.frames.length);
    assert.doesNotMatch(page, /<script/iu);
    assert.equal(run.artifacts[0].data.harness, "playwright");
    if (
      env.RELAY_REDACTION_MODE !== "on" &&
      !["true", "1", "enabled"].includes(env.RELAY_REDACTION_MODE)
    ) {
      assert.equal(run.evidence.channels.screenshot.status, "captured", run.error ?? run.title);
      assert.ok((await readFile(join(directory, run.frames.at(-1).path))).length > 500);
    }
    saved.push(run);
  }
  return saved;
}

try {
  await symlink(deps, join(root, "node_modules"), "junction");
  await writeFile(
    join(root, "playwright.config.cjs"),
    `
    module.exports = {
      workers: 1, timeout: 60000, reporter: "list",
      use: { offline: true, serviceWorkers: "block", screenshot: "on", browserName: "chromium" },
    };
  `,
  );
  const source = await readFile(fixture, "utf8");
  await writeFile(spec, source);
  const baseline = await run(1);
  assert.equal(baseline.length, 25);
  const grouped = (status) => baseline.filter((run) => run.status === status);
  assert.equal(
    grouped("succeeded").length,
    20,
    JSON.stringify(
      baseline.filter((run) => run.status !== "succeeded").map((run) => [run.title, run.error]),
    ),
  );
  assert.equal(grouped("failed").length, 2);
  assert.equal(grouped("blocked").length, 3);
  assert.deepEqual(
    [...new Set(grouped("blocked").map((item) => item.error))],
    ["Sign-in required. Test account session expired."],
  );
  const flaky = grouped("succeeded").filter(
    (item) => item.artifacts[0].data.upstreamStatus === "flaky",
  );
  assert.equal(flaky.length, 1);
  assert.equal(flaky[0].attempts, 2);
  const regression = grouped("failed").find(
    (item) => item.failureCategory === "deterministic-assertion",
  );
  assert.match(regression?.title ?? "", /Coupon halves/u);
  const selector = grouped("failed").find((item) => item.failureCategory === "locator");
  assert.match(selector?.title ?? "", /public test ID/u);

  // The only approved patch replaces this one locator in the disposable copy.
  // Verify the unchanged assertion on a fresh page and retain the original failure.
  const original = 'getByTestId("add-product")';
  const reviewed = 'getByTestId("add-item")';
  assert.equal(source.split(original).length, 2);
  await writeFile(spec, source.replace(original, reviewed));
  const rerun = await run(0, "--grep", "Add with the public test ID");
  assert.equal(rerun.length, 1);
  assert.equal(rerun[0].action, selector.action);
  assert.notEqual(rerun[0].id, selector.id);
  assert.equal(rerun[0].outcome, "passed");
  assert.ok(
    rerun[0].steps.some((step) => JSON.parse(step.log).api === "expect" && step.status === "ok"),
  );
  console.log(
    "Verified 25 local Playwright Runs. 20 passed (1 on retry), 3 shared sign-in blocks, 1 regression and 1 stale selector. The reviewed selector fix passed its isolated rerun.",
  );
} finally {
  await rm(root, { recursive: true, force: true });
}
