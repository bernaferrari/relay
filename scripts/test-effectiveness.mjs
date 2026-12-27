/** Run one unchanged checkout test against controlled changes to the offline
 * Alpine Rail sample. Only a failure of the intended assertion is a detection. */
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";

const cases = [
  { name: "baseline" },
  { name: "slow-confirmation", mode: "slow" },
  { name: "wrong-route", check: "Route", replace: ["Zurich → Milan", "Zurich → Basel"] },
  { name: "wrong-total", check: "Total", replace: ["2 seats · €148", "2 seats · €184"] },
  { name: "missing-button", check: "Reserve", mode: "missing" },
  { name: "sold-out", check: "Confirmation", mode: "sold-out" },
];

// Only the HTML differs. No expectation, test filter or timeout depends on the mutation.
const spec = `
const { test, expect } = require("@playwright/test");
const pages = require("./pages.json");
for (const [name, html] of Object.entries(pages)) {
  test(name, async ({ page }) => {
    await page.setContent(html);
    expect(await page.locator("h1").innerText(), "Route").toBe("Zurich → Milan");
    expect(await page.locator("footer b").innerText(), "Total").toBe("2 seats · €148");
    const reserve = page.getByRole("button", {name: "Reserve seats", exact:true});
    expect(await reserve.isVisible(), "Reserve").toBe(true);
    await reserve.click();
    const confirmation = page.locator("h2");
    await confirmation.waitFor({state:"visible"});
    expect(await confirmation.innerText(), "Confirmation").toBe("Booking confirmed");
  });
}
`;

const checks = ["Route", "Total", "Reserve", "Confirmation"];

function classify({ name, check }, run) {
  const base = { name, expected: check ?? "pass" };
  if (!run || run.attempts !== 1) return { ...base, result: "inconclusive" };
  const assertions = run.steps.filter((step) => JSON.parse(step.log).api === "expect");
  if (run.steps.some((step) => step.status === "error" && !assertions.includes(step)))
    return { ...base, result: "inconclusive" };
  const failed = assertions.find((step) => step.status === "error");
  const index = failed ? assertions.indexOf(failed) : checks.length;
  const proof = checks
    .slice(0, index)
    .every((title, i) => assertions[i]?.title === title && assertions[i].status === "ok");
  if (proof && run.status === "succeeded" && !failed && assertions.length === checks.length)
    return { ...base, result: check ? "missed" : "passed" };
  if (
    proof &&
    run.status === "failed" &&
    run.failureCategory === "deterministic-assertion" &&
    failed &&
    failed.title === checks[index] &&
    assertions.length === index + 1
  ) {
    if (!check) return { ...base, result: "false-alarm", failed: failed.title };
    if (failed.title === check) return { ...base, result: "detected", failed: failed.title };
  }
  return { ...base, result: "inconclusive", ...(failed ? { failed: failed.title } : {}) };
}

export function scoreEffectiveness(results) {
  const valid =
    results.length === cases.length &&
    cases.every(
      ({ name, check }) =>
        results.filter(
          (r) =>
            r.name === name &&
            (check
              ? r.expected === check &&
                ((r.result === "detected" && r.failed === check) || r.result === "missed")
              : r.result === "passed"),
        ).length === 1,
    );
  const defects = cases.filter((c) => c.check).length;
  const detected = results.filter((row) => row.result === "detected").length;
  const missed = results.filter((row) => row.result === "missed").length;
  return {
    fixture: "Alpine Rail",
    status: valid ? (missed ? "failed" : "passed") : "inconclusive",
    controls: cases.length - defects,
    defects,
    detected: valid ? detected : null,
    missed: valid ? missed : null,
    detectionRate: valid ? detected / defects : null,
    results,
  };
}

async function run(root) {
  await import("tsx");
  const { runPlaywrightCommand } = await import("../packages/cli/src/playwright-command.ts");
  const { railDemo } = await import("../packages/server/src/rail-demo.ts");
  const pages = Object.fromEntries(
    cases.map((item) => {
      const html = railDemo(item.mode);
      const changed = item.replace ? html.replace(...item.replace) : html;
      if (item.name !== "baseline" && changed === railDemo())
        throw new Error("Unapplied fixture change: " + item.name);
      return [item.name, changed];
    }),
  );
  await symlink(
    join(import.meta.dirname, "../packages/cli/node_modules"),
    join(root, "node_modules"),
    "dir",
  );
  await writeFile(join(root, "pages.json"), JSON.stringify(pages));
  await writeFile(join(root, "rail.spec.cjs"), spec);
  await writeFile(
    join(root, "playwright.config.cjs"),
    `
    module.exports = {
      workers:1, retries:0, timeout:30000, reporter:"list",
      use: { headless:true, offline:true, serviceWorkers:"block", browserName:"chromium" },
    };`,
  );
  const directory = join(root, "runs");
  let stdout = "";
  const exit = await runPlaywrightCommand(
    ["playwright", "run", "--name", "offline-rail", "--json", "--quiet"],
    {
      stderr: process.stderr,
      stdout: new Writable({
        write(chunk, _, done) {
          stdout += String(chunk);
          done();
        },
      }),
    },
    {
      ...process.env,
      RELAY_CALLER_CWD: root,
      RELAY_WORKSPACE_ROOT: root,
      RELAY_RUNS_DIR: directory,
      RELAY_STATE_DIR: join(root, "state"),
      PW_TEST_REPORTER: undefined,
      PWDEBUG: undefined,
      DEBUG: undefined,
      PLAYWRIGHT_HTML_OPEN: "never",
      GITHUB_SHA: undefined,
      CI_COMMIT_SHA: undefined,
    },
  );
  const { result } = JSON.parse(stdout);
  if (![0, 1].includes(exit) || result.errors.length || result.runs.length !== cases.length)
    throw new Error("The runner did not complete every test cleanly.");
  const runs = await Promise.all(
    result.runs.map(async ({ id }) =>
      JSON.parse(await readFile(join(directory, id, "run.json"), "utf8")),
    ),
  );
  return scoreEffectiveness(
    cases.map((item) =>
      classify(
        item,
        runs.find(
          (run) =>
            run.title.endsWith(" › " + item.name + " · chromium") ||
            run.title === "Playwright · " + item.name + " · chromium",
        ),
      ),
    ),
  );
}

if (import.meta.main) {
  let root;
  try {
    root = await mkdtemp(join(tmpdir(), "relay-effectiveness-"));
    const summary = await run(root);
    if (summary.status === "inconclusive")
      console.error(
        "Verify Playwright Chromium is installed and the Relay evidence policy retains assertion names.",
      );
    console.log(JSON.stringify(summary, null, 2));
    process.exitCode = summary.status === "passed" ? 0 : summary.status === "failed" ? 1 : 3;
  } catch (error) {
    console.error(error.message);
    console.log(JSON.stringify(scoreEffectiveness([]), null, 2));
    process.exitCode = 3;
  } finally {
    if (root) await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}
