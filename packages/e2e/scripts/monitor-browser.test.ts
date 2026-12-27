import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { chromium, type Page } from "playwright-core";
import { monitorPage } from "../src/fleet-monitor-view.js";
import { defaults, parseSuite } from "../src/suite.js";

async function planner(t: TestContext, html: string) {
  const directory = await mkdtemp(join(tmpdir(), "relay-planner-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "monitor.html");
  await writeFile(path, html);
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.goto(pathToFileURL(path).href);
  return { page, fields: page.locator("#planner form input") };
}

async function save(page: Page, tests: number, target: string, offset: number) {
  await page.locator("#save-suite").click();
  await page.locator("#suite-dialog[open]").waitFor();
  assert.equal(await page.locator("#minimum-tests").inputValue(), String(tests));
  assert.equal(await page.locator("#suite-target").inputValue(), target);
  assert.equal(await page.locator("#offset-minutes").inputValue(), String(offset));
}

async function download(page: Page) {
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    page.locator("#download-suite").click(),
  ]);
  assert.equal(file.suggestedFilename(), "suite.json");
  // The worker's parser rejects host fields, including machine count, paths and trust.
  return parseSuite(await readFile(await file.path(), "utf8"));
}

test("the offline planner exports an 800-test suite with zero Macs at phone and desktop widths", async (t) => {
  const { page, fields } = await planner(t, monitorPage(null));
  assert.equal(await fields.nth(0).inputValue(), "800");
  await fields.nth(2).fill("0");
  assert.match(await page.locator("#outcome").innerText(), /No Macs selected/);
  for (const width of [390, 1200]) {
    await page.setViewportSize({ width, height: 800 });
    await save(page, 800, "macOS", 0);
    const overflow = await page
      .locator("html, #planner, #suite-dialog")
      .evaluateAll((elements) =>
        elements.filter((el) => el.scrollWidth > el.clientWidth).map((el) => el.id || el.tagName),
      );
    assert.deepEqual(overflow, [], "Horizontal overflow at " + width + "px");
    assert.deepEqual(await download(page), { ...defaults, minimumTests: 800 });
  }
  await fields.nth(0).fill("36");
  await save(page, 36, "macOS", 0);
  assert.deepEqual(await download(page), { ...defaults, minimumTests: 36 });
});

const suite = {
  ...defaults,
  minimumTests: 23,
  periodMinutes: 120,
  offsetMinutes: 15,
  target: "Demo",
};

test("a loaded suite restores its exact test count and schedule and exports edited settings", async (t) => {
  const { page, fields } = await planner(t, monitorPage(null, false, suite));
  const [tests, seconds, , period, batch, overhead, reserve] = await fields.all();
  assert.equal(await tests.inputValue(), "23");
  assert.equal(await period.inputValue(), "120");
  await tests.fill("30");
  await seconds.fill("47.2");
  await batch.fill("8");
  await overhead.fill("11.1");
  await reserve.fill("6");
  await save(page, 23, "Demo", 15);
  await page.locator("#minimum-tests").fill("20");
  await page.locator("#suite-target").fill("Demo-Staging");
  await page.locator("#offset-minutes").fill("30");
  assert.deepEqual(await download(page), {
    ...suite,
    minimumTests: 20,
    target: "Demo-Staging",
    offsetMinutes: 30,
    estimateSeconds: 48,
    batch: 8,
    overheadSeconds: 12,
    reserveMinutes: 6,
  });
});

test("shortening the window lets the user correct a loaded UTC offset before downloading", async (t) => {
  const { page, fields } = await planner(t, monitorPage(null, false, suite));
  await fields.nth(3).fill("15");
  await save(page, 23, "Demo", 15);
  const offset = page.locator("#offset-minutes");
  assert.equal(await offset.getAttribute("max"), "14");
  assert.equal(await offset.evaluate((el) => el.matches(":focus:invalid")), true);
  assert.match(await page.locator("#dialog-error").innerText(), /0 to 14 minutes/);
  const downloads: string[] = [];
  page.on("download", (file) => downloads.push(file.suggestedFilename()));
  await page.locator("#download-suite").click();
  assert.equal(await page.locator("#suite-dialog").isVisible(), true);
  await offset.fill("14");
  assert.deepEqual(await download(page), { ...suite, periodMinutes: 15, offsetMinutes: 14 });
  assert.deepEqual(downloads, ["suite.json"]);
});

test("a period that cannot repeat daily explains the error without downloading a suite", async (t) => {
  const { page, fields } = await planner(t, monitorPage(null));
  const downloads: string[] = [];
  page.on("download", (file) => downloads.push(file.suggestedFilename()));
  await fields.nth(6).fill("1");
  await fields.nth(3).fill("7");
  await page.locator("#save-suite").click();
  const error = page.locator("#save-error");
  await error.waitFor();
  assert.match(await error.innerText(), /divides a UTC day/);
  assert.equal(await page.locator("#suite-dialog").isVisible(), false);
  assert.deepEqual(downloads, []);
});

test("editing a saved workload retains its reviewed test selection", async (t) => {
  const locked = { ...suite, selectionDigest: "a".repeat(64) };
  const { page, fields } = await planner(t, monitorPage(null, false, locked));
  await fields.nth(1).fill("47");
  await save(page, 23, "Demo", 15);
  assert.equal(await page.locator("#suite-target").isEditable(), false);
  assert.deepEqual(await download(page), { ...locked, estimateSeconds: 47 });
});
