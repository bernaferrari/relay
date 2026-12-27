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

import { resolveBrowserExecutable } from "../packages/core/src/browser/browser-executable.ts";
import { railDemo } from "../packages/server/src/rail-demo.ts";
const reliability = process.argv.includes("--reliability");
const firstReplay = process.argv.includes("--first-replay");
const portable = process.argv.includes("--portable");
const rail = firstReplay || reliability || portable || process.argv.includes("--rail");
const stableRuns = reliability ? 100 : 1;
const root = resolve(import.meta.dirname, "..");
const { chromium } = createRequire(resolve(root, "packages/core/package.json"))("playwright-core");
const workspace = await mkdtemp(resolve(tmpdir(), "relay-recorded-check-"));
if (portable) {
  for (const key of Object.keys(process.env)) {
    if (/API_KEY|MODEL_PROVIDER|MODEL_BASE_URL|GITHUB_STEP_SUMMARY/u.test(key))
      delete process.env[key];
  }
}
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
  if (rail) {
    response.end(railDemo(result));
    return;
  }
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
  const [ready] = await once(service.stdout, "data", {
    signal: AbortSignal.timeout(portable ? 90_000 : 45_000),
  });
  process.env.RELAY_URL = ready.toString().match(/http:\/\/127\.0\.0\.1:\d+/u)?.[0];
  assert.match(process.env.RELAY_URL, /^http:/u, ready.toString());
  renderer = await createVite({
    configFile: resolve(root, "packages/app/vite.config.ts"),
    cacheDir: resolve(workspace, "vite-cache"),
    server: { host: "127.0.0.1", port: 0, strictPort: false, hmr: false },
    logLevel: "error",
  });
  await renderer.listen();
  const { path, configured } = resolveBrowserExecutable();
  if (configured && !path) throw new Error("RELAY_BROWSER_EXECUTABLE is not executable");
  browser = await chromium.launch({ executablePath: path ?? chromium.executablePath() });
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
  const base = `http://127.0.0.1:${renderer.httpServer.address().port}`;
  const opened = Date.now();
  let target = `http://127.0.0.1:${fixture.address().port}`;
  if (rail) {
    await page.goto(base + "/#/tests");
    await text("Try sample").waitFor();
    if (process.env.RELAY_FIRST_SCREENSHOT)
      await page.screenshot({ path: process.env.RELAY_FIRST_SCREENSHOT });
    await click("Try sample");
    const sample = await page.locator("#new-test-website").inputValue();
    if (firstReplay) target = sample;
    else {
      const demo = await browser.newPage();
      await demo.goto(sample);
      await demo.getByRole("button", { name: "Reserve seats" }).click({ timeout: 5000 });
      await demo.getByText("Booking confirmed").waitFor();
      await demo.close();
      console.log("Bundled sample works");
    }
  } else await page.goto(base + "/#/tests/new");
  if (!firstReplay) await page.locator("#new-test-website").fill(target);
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
  const viewport = await canvas.evaluate((node) => ({ width: node.width, height: node.height }));
  const reference = await browser.newPage({ viewport });
  await reference.goto(target);
  const box = await reference.locator("button").boundingBox();
  await reference.close();
  const point = await canvas.evaluate((node, box) => {
    const rect = node.getBoundingClientRect();
    const scale = Math.min(rect.width / node.width, rect.height / node.height);
    return {
      x: (rect.width - node.width * scale) / 2 + (box.x + box.width / 2) * scale,
      y: (rect.height - node.height * scale) / 2 + (box.y + box.height / 2) * scale,
    };
  }, box);
  console.log("Capturing steps");
  await canvas.click({ position: point });
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Fullscreen recording" }).waitFor();
  const clickLabel = rail ? "Click “Reserve seats”" : "Click “Pay now”";
  await text(clickLabel).waitFor();
  if (rail) {
    await text("Add check").waitFor({ timeout: 10000 });
    await click("Add check");
    await text("Check “Booking confirmed” is on screen").waitFor();
  } else {
    await page.getByRole("button", { name: "Add check or wait", exact: true }).click();
    await click("Check it is on screen");
    await click("Done");
    await click("Add step");
    await text("Add step").waitFor({ state: "hidden" });
  }
  await click("Stop and review");
  await text("Recording verified").waitFor();
  await page.locator("#review-test-name").fill("Checkout confirmation");
  await page.locator("#review-test-name").blur();
  console.log("Saving test");
  await click("Save test");
  await page.waitForURL(/#\/tests\/test-/u);
  await text(clickLabel).waitFor();
  await text(
    rail ? "Check “Booking confirmed” is on screen" : "Check “Done” is on screen",
  ).waitFor();
  if (portable) {
    const { checkPortableRecording } = await import("./portable-browser-check.mjs");
    await checkPortableRecording(page, (mode) => {
      result = mode;
    });
  } else if (process.argv.includes("--agent")) {
    const { benchmarkAgent } = await import("./agent-live.mjs");
    await benchmarkAgent({
      root,
      url: process.env.RELAY_URL,
      change: (text) => {
        result = text;
      },
    });
  } else await checkReports();

  async function checkReports() {
    const reports = new Set();
    let failedReport;
    let passes = 0;
    const started = Date.now();
    const scenarios = rail
      ? [
          ...Array.from({ length: stableRuns }, () => ["available", "Passed"]),
          ["sold-out", "Failed"],
          ["missing", "Failed"],
          ["slow", "Passed"],
          ["offline", "Could not run"],
        ]
      : [
          ["Done", "Passed"],
          ["Done", "Passed"],
          ["History", "Failed"],
          ["Done", "Passed"],
          ["Declined", "Failed"],
          ["Done", "Passed"],
        ];
    for (const [value, verdict] of firstReplay ? scenarios.slice(0, 1) : scenarios) {
      result = value;
      if (value === "offline")
        await new Promise((done) => {
          fixture.close(done);
          fixture.closeAllConnections();
        });
      await text("Run on").waitFor();
      await click("Run");
      await page.waitForFunction(
        (seen) =>
          [...document.querySelectorAll('main a[href*="/runs/"]')].some(
            (link) =>
              link.textContent.includes("Open report") && !seen.includes(link.getAttribute("href")),
          ),
        [...reports],
        { timeout: 100_000 },
      );
      const report = page.getByRole("link", { name: /Last run.*Open report/u });
      const href = await report.getAttribute("href");
      const actual = await report.innerText();
      if (value === "available" && reliability) {
        if (actual.includes("Passed")) passes++;
        else console.error("Unexpected result", reports.size + 1, actual);
      } else assert.ok(actual.includes(verdict), actual);
      assert.ok(href && !reports.has(href), "Expected a fresh run report");
      reports.add(href);
      if (verdict === "Failed") failedReport = new URL(href, page.url()).href;
      console.log(reports.size, value, actual.replaceAll("\n", " "), href, Date.now() - started);
      if (reliability && value === "available" && (reports.size > 1 || passes === 0)) continue;
      if (rail && reports.size === 1) {
        const firstReplayMs = Date.now() - opened;
        console.log("First replay from opening Relay (ms)", firstReplayMs);
        if (firstReplay && process.env.RELAY_SETUP_STARTED_MS) {
          const total = Date.now() - Number(process.env.RELAY_SETUP_STARTED_MS);
          console.log("Setup through first replay (ms)", total);
          assert.ok(total < 120000, "Setup through first replay exceeded two minutes");
        }
        assert.ok(firstReplayMs < 120000, "First replay exceeded two minutes");
      }
      if (rail) {
        const review = await browser.newPage();
        await review.goto(new URL(href, page.url()).href);
        await review.getByText(verdict, { exact: true }).first().waitFor({ timeout: 12000 });
        if (verdict !== "Passed")
          await review.getByRole("button", { name: "Copy for agent" }).waitFor({ timeout: 5000 });
        if (value === "sold-out") {
          await review
            .getByText(/Visible headings: .*Train sold out/u)
            .first()
            .waitFor({ timeout: 5000 });
          await review.getByRole("button", { name: "Compare runs" }).waitFor({ timeout: 10000 });
          if (process.env.RELAY_CHECK_SCREENSHOT)
            await review.screenshot({ path: process.env.RELAY_CHECK_SCREENSHOT });
          await review.getByRole("button", { name: "Compare runs" }).click({ timeout: 10000 });
          await review
            .getByRole("dialog")
            .getByText("Previous pass", { exact: false })
            .first()
            .waitFor({ timeout: 10000 });
          await review.getByRole("dialog").getByRole("img").nth(1).waitFor({ timeout: 10000 });
        }
        await review.close();
      }
    }
    if (reliability) {
      console.log(`Stable replays: ${passes}/${stableRuns}`);
      assert.ok(passes / stableRuns >= 0.99, "Expected at least 99% successful replays");
    }
    if (rail) return;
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
    assert.equal(
      await page.getByRole("button", { name: "Previous screenshot" }).isDisabled(),
      true,
    );
    await text("Screenshot 1 of 1").waitFor();
    await text("At failure").waitFor();
    assert.doesNotMatch(await page.locator("body").innerText(), /failed:primary:/u);
    console.log("Screenshots show the failure image without internal labels");
  }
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
  fixture.closeAllConnections();
  fixture.close();
  await rm(workspace, { recursive: true, force: true, maxRetries: 3 });
}
