#!/usr/bin/env node
/** Real Chrome regression test. The test app, Relay state and Vite port are isolated. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createServer as createVite } from "vite";

const root = resolve(import.meta.dirname, "..");
const { chromium } = createRequire(resolve(root, "packages/core/package.json"))("playwright-core");
const workspace = await mkdtemp(resolve(tmpdir(), "relay-recorded-check-"));
Object.assign(process.env, {
  RELAY_WORKSPACE_ROOT: workspace,
  RELAY_STATE_DIR: resolve(workspace, ".relay"),
  RELAY_RUNS_DIR: resolve(workspace, "runs"),
  RELAY_SKIP_BROWSER_WARMUP: "1",
  RELAY_SKIP_MAP_BACKFILL: "1",
});
let result = "Done";
const fixture = createServer((_request, response) => {
  response.writeHead(200, {
    "Content-Type": "text/html",
    "Cache-Control": "no-store",
    Connection: "close",
  });
  // A small change near the top left should still produce distinct saved screens.
  if (result === "History") {
    response.end(
      `<button onclick="document.body.innerHTML='<section>Previous order<button>Done</button></section>'">Pay now</button>`,
    );
    return;
  }
  response.end(`<button onclick="this.textContent='${result}'">Pay now</button>`);
});
let service, renderer, browser, page;
try {
  await new Promise((ready) => fixture.listen(0, "127.0.0.1", ready));
  service = spawn(
    process.execPath,
    ["--import", "tsx", "packages/server/src/index.ts", "--port", "0"],
    {
      cwd: root,
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  const [ready] = await once(service.stdout, "data", { signal: AbortSignal.timeout(45_000) });
  process.env.RELAY_URL = ready.toString().match(/http:\/\/127\.0\.0\.1:\d+/u)?.[0];
  assert.match(process.env.RELAY_URL, /^http:/u, ready.toString());
  renderer = await createVite({
    configFile: resolve(root, "packages/app/vite.config.ts"),
    server: { host: "127.0.0.1", port: 0, strictPort: false, hmr: false },
    logLevel: "error",
  });
  await renderer.listen();
  browser = await chromium.launch(
    process.env.RELAY_BROWSER_EXECUTABLE
      ? { executablePath: process.env.RELAY_BROWSER_EXECUTABLE }
      : { channel: "chrome" },
  );
  page = await browser.newPage({ viewport: { width: 1366, height: 820 } });
  page.setDefaultTimeout(40_000);
  page.on("response", async (response) => {
    if (response.url().endsWith("/preflight")) {
      const body = await response.json().catch(() => undefined);
      if (!body?.preflight?.ok)
        console.error("Browser check", response.status(), body?.preflight?.checks);
    }
  });
  page.on("pageerror", (error) => console.error(error.message));
  const text = (name) => page.getByText(name, { exact: true }).first();
  const click = (name) => text(name).click();
  await page.goto(`http://127.0.0.1:${renderer.httpServer.address().port}/#/tests/new`);
  await page.locator("#new-test-website").fill(`http://127.0.0.1:${fixture.address().port}`);
  console.log("Recording checkout");
  await click("Start recording");
  await text("Stop and review").waitFor();
  const canvas = page.locator('[data-slot="capture-live-target"]');
  // A canvas initially has the HTML default 300 × 150 buffer. The first
  // decoded browser frame sets both attributes and enables interaction.
  await page
    .locator('[data-slot="capture-live-target"][width][height][aria-disabled="false"]')
    .waitFor();
  await page.setViewportSize({ width: 960, height: 630 });
  await page.waitForFunction(
    () =>
      document.querySelector('[data-slot="capture-live-target"]')?.getBoundingClientRect().width >
      600,
  );
  await page.setViewportSize({ width: 1366, height: 820 });
  await page.waitForFunction(
    () =>
      document.querySelector('[aria-label="Relay navigation"]')?.getBoundingClientRect().left >= 0,
  );
  const normalWidth = await canvas.evaluate((node) => node.getBoundingClientRect().width);
  await page.getByRole("button", { name: "Fullscreen recording" }).click();
  await page.getByRole("button", { name: "Exit fullscreen" }).waitFor();
  assert.ok((await canvas.evaluate((node) => node.getBoundingClientRect().width)) > normalWidth);
  // Use the rendered viewport scale, independent of the machine's pixel ratio.
  const point = await canvas.evaluate((node) => {
    const rect = node.getBoundingClientRect();
    const scale = Math.min(rect.width / node.width, rect.height / node.height);
    return {
      x: (rect.width - node.width * scale) / 2 + 36 * scale,
      y: (rect.height - node.height * scale) / 2 + 18 * scale,
    };
  });
  console.log("Capturing steps");
  await canvas.click({ position: point });
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Fullscreen recording" }).waitFor();
  await text("Click “Pay now”").waitFor();
  await page.getByRole("button", { name: "Add check or wait", exact: true }).click();
  await click("Check it is on screen");
  await click("Done");
  await click("Add step");
  await text("Add step").waitFor({ state: "hidden" });
  await click("Stop and review");
  await text("Recording verified").waitFor();
  await page.locator("#review-test-name").fill("Checkout confirmation");
  await page.locator("#review-test-name").blur();
  console.log("Saving test");
  await click("Save test");
  await page.waitForURL(/#\/tests\/test-/u);
  await text("Click “Pay now”").waitFor();
  await text("Check “Done” is on screen").waitFor();
  const reports = new Set();
  let failedReport;
  for (const [value, verdict] of [
    ["Done", "Passed"],
    ["Done", "Passed"],
    ["History", "Failed"],
    ["Done", "Passed"],
    ["Declined", "Failed"],
    ["Done", "Passed"],
  ]) {
    result = value;
    await text("Run on").waitFor();
    await click("Run");
    const report = page.getByRole("link", { name: /Open report/u }).filter({ hasText: verdict });
    await page.waitForFunction(
      (seen) =>
        [...document.querySelectorAll('main a[href*="/runs/"]')].some(
          (link) =>
            link.textContent.includes("Open report") && !seen.includes(link.getAttribute("href")),
        ),
      [...reports],
      { timeout: 100_000 },
    );
    await report.waitFor({ timeout: 100_000 });
    const href = await report.getAttribute("href");
    assert.ok(href && !reports.has(href), "Expected a fresh run report");
    reports.add(href);
    if (verdict === "Failed") failedReport = new URL(href, page.url()).href;
    console.log(`${value} → ${verdict}`);
  }
  assert.ok(failedReport);
  await page.getByRole("button", { name: "Run history" }).click();
  const checkFailures = async (scope) => {
    await scope
      .getByRole("link")
      .filter({ hasText: /in the recorded section/u })
      .waitFor();
    await scope
      .getByRole("link")
      .filter({ hasText: /but saw “Declined”/u })
      .waitFor();
  };
  await checkFailures(page.getByRole("dialog"));
  await click("View all runs");
  await page
    .getByRole("button", { name: "Remove test filter for Checkout confirmation" })
    .waitFor();
  await page.getByRole("tab", { name: "Failed", exact: true }).click();
  await checkFailures(page.getByRole("main"));
  console.log("History and filtered runs distinguish both failed checks");
  const search = page.getByRole("searchbox", { name: "Search runs" });
  await search.fill("absent test");
  await text("No runs match your search").waitFor();
  await click("Clear search");
  await page.locator("main a[href*='/runs/']").first().waitFor();
  const params = new URLSearchParams(new URL(page.url()).hash.split("?")[1]);
  assert.equal(params.get("view"), "failed");
  assert.ok(params.get("test"));
  console.log("Test history opens with the correct filters and keeps them after clearing search");
  await page.goto(new URL("#/tests", page.url()).href);
  const libraryTest = page.locator("main a").filter({ hasText: "Checkout confirmation" }).first();
  await libraryTest.getByText("Passed", { exact: true }).waitFor();
  console.log("The test library shows the latest pass after returning from history");
  await page.goto(failedReport);
  const explanation = page.getByText(/Expected “Done”, but saw “Declined”/u).first();
  await explanation.waitFor();
  console.log("Failure report shows the expected and observed labels");
  if (process.env.RELAY_CHECK_SCREENSHOT) {
    await text("Loading app").waitFor({ state: "hidden" });
    await page.screenshot({ path: process.env.RELAY_CHECK_SCREENSHOT });
  }
  await click("Screenshots");
  const failure = page.getByRole("button", { name: /At failure/u });
  await failure.waitFor();
  assert.equal(await failure.getAttribute("aria-pressed"), "true");
  assert.equal(await page.getByRole("button", { name: "Previous screenshot" }).isDisabled(), true);
  await text("Screenshot 1 of 1").waitFor();
  await text("At failure").waitFor();
  assert.doesNotMatch(await page.locator("body").innerText(), /failed:primary:/u);
  console.log("Screenshots show the failure image without internal labels");
} catch (error) {
  if (page)
    console.error(
      await page
        .locator("body")
        .innerText({ timeout: 2000 })
        .catch(() => ""),
    );
  throw error;
} finally {
  await page?.close().catch(() => undefined);
  const closing = browser?.close();
  if (service && service.exitCode === null && !service.signalCode) {
    service.kill("SIGINT");
    await once(service, "exit", { signal: AbortSignal.timeout(8000) }).catch(() =>
      service.kill("SIGKILL"),
    );
  }
  renderer?.httpServer?.closeAllConnections();
  await Promise.all([renderer?.close(), closing]);
  fixture.close();
  await rm(workspace, { recursive: true, force: true, maxRetries: 3 });
}
