import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { runCli } from "../packages/cli/src/index.ts";

async function cli(env, args, expected = 0) {
  let output = "";
  const code = await runCli([...args, "--json"], {
    env,
    streams: {
      stdout: {
        write: (line) => {
          output += line;
        },
      },
      stderr: process.stderr,
    },
  });
  assert.equal(code, expected, `relay ${args.join(" ")} returned ${code}\n${output}`);
  const { result } = JSON.parse(output);
  assert.ok(result, output);
  return result;
}

async function checkCopy(page, yaml) {
  // Exercise the real menu and server without touching the system clipboard.
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        async writeText(text) {
          window.copiedYaml = text;
        },
      },
    });
  });
  await page.getByRole("button", { name: "More test actions" }).click();
  await page.getByText("Copy portable YAML", { exact: true }).click();
  await page.getByText(/Copied portable YAML/u).waitFor();
  assert.equal(await page.evaluate(() => window.copiedYaml), yaml);
  console.log("App and CLI exported identical YAML");
}

async function checkDescribe(page) {
  await page.goto(new URL("/#/tests/new", page.url()).href);
  await page.getByRole("radio", { name: "Describe steps" }).click();
  const address = page.locator("#new-test-website");
  await address.fill("");
  await page.getByRole("button", { name: /train booking/iu }).click();
  const demo = new URL(await address.inputValue());
  assert.equal(demo.pathname, "/relay/demo/rail");
  assert.ok([new URL(page.url()).origin, process.env.RELAY_URL].includes(demo.origin));
  assert.match(await page.locator("#new-test-goal-help").innerText(), /2 steps run locally/u);
  await page.getByRole("button", { name: "Create test", exact: true }).click();
  await page.waitForURL(/#\/tests\/test-/u);
  await page.getByText("Run on", { exact: true }).waitFor();
  await page.getByText("Run", { exact: true }).first().click();
  const report = page.getByRole("link", { name: /Last run.*Open report/u });
  const allow = page.getByRole("button", { name: "Allow and run once" });
  await allow.or(report).first().waitFor({ timeout: 100_000 });
  if (await allow.isVisible()) await allow.click();
  await report.waitFor({ timeout: 100_000 });
  assert.match(await report.innerText(), /Passed/u);
  console.log("Described the train booking in the app and passed without a model");
}

/** Cross the actual CLI and HTTP boundaries twice. The only artifact passed
 * between the two isolated workspaces is the portable YAML string. */
export async function checkPortableRecording(page, change) {
  const { yaml } = await cli(process.env, ["show", "Checkout confirmation", "--portable"]);
  await checkCopy(page, yaml);
  await checkDescribe(page);
  assert.match(yaml, /mode: local/u);
  assert.match(yaml, /Click "Reserve seats"/u);
  assert.doesNotMatch(yaml, /recorded:|\.png/u);
  const cwd = await mkdtemp(resolve(tmpdir(), "relay-portable-check-"));
  const env = {
    ...process.env,
    RELAY_WORKSPACE_ROOT: cwd,
    RELAY_CALLER_CWD: cwd,
    RELAY_STATE_DIR: resolve(cwd, ".relay"),
    RELAY_RUNS_DIR: resolve(cwd, "runs"),
    RELAY_URL: undefined,
  };
  const service = spawn(
    process.execPath,
    ["--import", "tsx", "packages/server/src/index.ts", "--port", "0"],
    {
      env,
      cwd: resolve(import.meta.dirname, ".."),
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  try {
    const [ready] = await once(service.stdout, "data", { signal: AbortSignal.timeout(90_000) });
    env.RELAY_URL = ready.toString().match(/http:\/\/127\.0\.0\.1:\d+/u)?.[0];
    assert.ok(env.RELAY_URL, ready.toString());
    assert.deepEqual((await cli(env, ["apps"])).appMaps, []);
    await writeFile(resolve(cwd, "booking.yaml"), yaml);
    const args = [
      "ci",
      "booking.yaml",
      "--device",
      "browser",
      "--confirm",
      "--junit",
      "report.xml",
    ];
    const good = await cli(env, args);
    assert.equal(good.totals.passed, 1);
    const [pass] = good.verdicts;
    assert.equal(pass.steps.length, 2);
    for (const step of pass.steps) {
      assert.equal(step.status, "passed");
      assert.ok(step.screenshot, JSON.stringify(pass));
      await access(step.screenshot);
    }
    console.log("Portable recording passed in an empty workspace with both screenshots");
    change("sold-out");
    const bad = await cli(env, args, 1);
    assert.equal(bad.totals.failed, 1);
    const [failure] = bad.verdicts;
    assert.notEqual(failure.runId, pass.runId);
    assert.match(failure.steps[1].expected, /Booking confirmed/u);
    assert.match(failure.steps[1].saw, /Train sold out/u);
    assert.match(await readFile(resolve(cwd, "report.xml"), "utf8"), /<failure/u);
    console.log("Sold-out train failed with expected and observed text and a JUnit failure");
  } finally {
    if (service.exitCode === null && !service.signalCode) {
      service.kill("SIGINT");
      await once(service, "exit", { signal: AbortSignal.timeout(8_000) }).catch(() =>
        service.kill("SIGKILL"),
      );
    }
    await rm(cwd, { recursive: true, force: true, maxRetries: 3 });
  }
}
