import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  ciCommandArguments,
  playwrightCommandArguments,
  verdictFromReport,
} from "../.github/actions/relay/run-relay.mjs";
import { renderComment } from "../.github/actions/relay/post-comment.mjs";

test("Relay action keeps the published CLI defaults and forwards only configured options", () => {
  const args = ciCommandArguments("tests/", "", {});
  assert.deepEqual(args.slice(0, 3), ["ci", "tests/", "--output"]);
  assert.deepEqual(
    ciCommandArguments("tests/", "browser", {
      RELAY_CI_WORKERS: "2",
      RELAY_CI_SHARD: "1/2",
      RELAY_CI_COLD: "true",
      RELAY_CI_COMMIT: "abcdef0",
      RELAY_CI_BUILD_ID: "build 7",
      RELAY_CI_PROPOSE: "true",
      RELAY_CI_REPRODUCE: "false",
    }).slice(0, -4),
    [
      "ci",
      "tests/",
      "--device",
      "browser",
      "--workers",
      "2",
      "--shard",
      "1/2",
      "--commit",
      "abcdef0",
      "--build-id",
      "build 7",
      "--cold",
      "--propose-repairs",
    ],
  );
  assert.throws(() =>
    ciCommandArguments("tests/", "", { RELAY_CI_BUILD_ID: "--reproduce-failures" }),
  );
});

test("the PR verdict stays failed when a repeat passes and investigation details stay private", async () => {
  const body = renderComment({
    report: {
      kind: "relay-ci",
      totals: { failed: 2 },
      investigations: [
        {
          cases: [{ repeat: { outcome: "matched" } }, { repeat: { outcome: "passed" } }],
          handoff: { prompt: "private" },
        },
      ],
    },
  });
  assert.match(body, /❌ failed/);
  assert.match(body, /1 finding · 1 matched on repeat · 1 passed on repeat/);
  assert.doesNotMatch(body, /private/);
});

test("Playwright separates Relay options from the selected runner and project", () => {
  const defaults = playwrightCommandArguments("apps/shop", {});
  assert.deepEqual(defaults.slice(0, 4), ["playwright", "run", "apps/shop", "--output"]);
  assert.equal(defaults[5], "--junit");
  assert.equal(defaults[7], "--export");
  assert.equal(defaults.length, 9);
  const args = playwrightCommandArguments("apps/shop", {
    RELAY_CI_COMMIT: "abcdef0",
    RELAY_CI_BUILD_ID: "build 7",
    RELAY_CI_REPRODUCE: "true",
    RELAY_CI_WORKERS: "2",
    RELAY_CI_SHARD: "2/3",
    RELAY_PLAYWRIGHT_PROJECT: "Mobile Safari",
  });
  assert.deepEqual(args.slice(9), [
    "--commit",
    "abcdef0",
    "--build-id",
    "build 7",
    "--reproduce-failures",
    "--",
    "--workers=2",
    "--shard=2/3",
    "--project=Mobile Safari",
  ]);
  for (const env of [
    { RELAY_TESTS_INPUT: "test.yaml" },
    { RELAY_DEVICE: "browser" },
    { RELAY_CI_COLD: "true" },
    { RELAY_CI_PROPOSE: "true" },
    { RELAY_CI_WORKERS: "65" },
    { RELAY_CI_SHARD: "2/1" },
    { RELAY_PLAYWRIGHT_PROJECT: "--reporter=other" },
    { RELAY_CI_BUILD_ID: "--propose-repairs" },
  ])
    assert.throws(() => playwrightCommandArguments(".", env));
});

test("a nonzero CLI exit overrides a passing report in both action outputs and PRs", () => {
  const report = { kind: "relay-ci", totals: { passed: 1 } };
  assert.equal(verdictFromReport(report, 1), "error");
  const body = renderComment({ report, exitCode: "1" });
  assert.match(body, /could not run/);
  assert.doesNotMatch(body, /passed/);
  assert.equal(verdictFromReport({ ...report, totals: { passed: 1, failed: 1 } }, 1), "failed");
  assert.equal(verdictFromReport({ ...report, totals: { skipped: 1 } }, 3), "blocked");
  assert.equal(verdictFromReport({ ...report, totals: { passed: 1, failed: "2" } }, 0), "error");
});

test("consecutive Playwright action invocations isolate reports and evidence on a shared checkout", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "relay-action-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "shop tests"));
  await mkdir(join(root, ".relay/tests"), { recursive: true });
  await writeFile(join(root, ".relay/tests/login.yaml"), "name: Login\n");
  // Use only the test double, even on a machine with a real npx executable.
  await writeFile(
    join(root, "npx"),
    `#!/usr/bin/env node
    const fs = require("node:fs");
    const args = process.argv.slice(2);
    if (process.env.MOCK_MODE === "saved") {
      if (args[2] === "ci" && args[3] === ".relay/tests/login.yaml") {
        const report = {kind:"relay-ci", totals:{passed:1}, verdicts:[{runId:"saved-run", status:"passed"}]};
        fs.writeFileSync(args[args.indexOf("--output") + 1], JSON.stringify(report));
      } else if (args[2] === "export" && args[3] === "saved-run") {
        const dir = args[args.indexOf("--out") + 1];
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(dir + "/trace-pack.json", "{}");
        fs.writeFileSync(dir + "/walkthrough.html", "evidence");
      } else process.exit(11);
      process.exit(0);
    }
    if (args[2] === "export") {
      fs.writeFileSync("unexpected-export", "true");
      process.exit(1);
    }
    if (args[2] !== "playwright" || args[3] !== "run" || !args[4].endsWith("shop tests")) process.exit(11);
    if (["fail", "empty"].includes(process.env.MOCK_MODE)) {
      console.error("private test diagnostics");
      process.exit(process.env.MOCK_MODE === "empty" ? 0 : 9);
    }
    if (!args.includes("--export")) process.exit(11);
    const runId = "playwright-abcd1234-1234-4321-abcd-000000000000";
    const dir = args[args.indexOf("--export") + 1] + "/" + runId;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(dir + "/trace-pack.json", "{}");
    const passed = { runId, status: "passed" };
    const report = { kind: "relay-ci", totals: { passed: 1 }, verdicts: [passed] };
    if (process.env.MOCK_MODE === "retry") {
      report.totals = { failed: 1, blocked: 1 };
      report.verdicts = [{runId, status:"failed"}, {runId:"", status:"blocked"}];
      report.investigations = [{ cases: [
        { repeat: { outcome: "passed", verdict: passed } },
        { repeat: { verdict: {runId: "../invalid"} } }
      ]}];
      process.exitCode = 1;
    } else {
      fs.writeFileSync(dir + "/walkthrough.html", "evidence");
    }
    fs.writeFileSync(args[args.indexOf("--output") + 1], JSON.stringify(report));
    fs.writeFileSync(args[args.indexOf("--junit") + 1], "<testsuite/>");
  `,
    { mode: 0o755 },
  );
  const action = fileURLToPath(new URL("../.github/actions/relay/run-relay.mjs", import.meta.url));
  async function invoke(mode) {
    const output = join(root, mode + ".txt");
    await promisify(execFile)(process.execPath, [action], {
      cwd: root,
      env: {
        PATH: [root, ...process.env.PATH.split(delimiter)].join(delimiter),
        GITHUB_WORKSPACE: root,
        GITHUB_OUTPUT: output,
        RELAY_PLAYWRIGHT_DIRECTORY: mode === "saved" ? "" : "shop tests",
        MOCK_MODE: mode,
      },
    });
    const text = await readFile(output, "utf8");
    return Object.fromEntries(
      [...text.matchAll(/^([\w-]+)<<[^\n]+\n([^\n]+)/gm)].map(([, key, value]) => [key, value]),
    );
  }
  const first = await invoke("pass");
  assert.equal(first.verdict, "passed");
  assert.equal(first["exit-code"], "0");
  assert.equal(first["evidence-exported"], "1");
  const retry = await invoke("retry");
  assert.equal(retry.verdict, "failed");
  assert.equal(retry["exit-code"], "1");
  assert.equal(retry["evidence-exported"], "0");
  const manifest = JSON.parse(
    await readFile(join(retry["results-directory"], "evidence-manifest.json"), "utf8"),
  );
  assert.equal(manifest.length, 1);
  assert.deepEqual(manifest[0].files, ["trace-pack.json"]);
  assert.equal(manifest[0].exported, false);
  assert.equal(manifest[0].path, "evidence/" + manifest[0].runId);
  await assert.rejects(readFile(join(root, "unexpected-export")), { code: "ENOENT" });
  const saved = await invoke("saved");
  assert.equal(saved.verdict, "passed");
  assert.equal(saved["evidence-exported"], "1");
  for (const [mode, code] of [
    ["fail", "9"],
    ["empty", "2"],
  ]) {
    const next = await invoke(mode);
    assert.equal(next.verdict, "error");
    assert.equal(next["exit-code"], code);
    assert.equal(next["evidence-exported"], "0");
    assert.notEqual(next["results-directory"], first["results-directory"]);
    await assert.rejects(readFile(next["results-file"]), { code: "ENOENT" });
    const diagnostic = await readFile(join(next["results-directory"], "action-error.txt"), "utf8");
    assert.doesNotMatch(diagnostic, /private test diagnostics/);
  }
});
