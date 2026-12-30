import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { chromium, type Page } from "playwright-core";
import { PNG } from "pngjs";
import { renderReview } from "./ide-review-page.js";

const fixture = (stepIndex: number) => ({
  file: "capture-" + stepIndex + ".png",
  caseId: "cancel",
  route: "draft",
  stepIndex,
  sha256: "1".repeat(64),
  reportSha256: "2".repeat(64),
});

test("private review lists only local captures, never artifact paths or extra fields", () => {
  const raw = { ...fixture(0), source: "/private/details", prompt: "</script>do-not-embed" };
  const html = renderReview([raw]);
  assert.match(html, /default-src 'none'; base-uri 'none'; form-action 'none'; img-src file:/);
  assert.doesNotMatch(html, /\/private\/details|do-not-embed|unsafe-inline|https?:\/\//);
  assert.match(html, /id="approve" disabled/);
  for (const match of html.matchAll(/<(style|script)>([\s\S]+?)<\/\1>/g)) {
    const hash = createHash("sha256").update(match[2]).digest("base64");
    assert.ok(html.includes("'sha256-" + hash + "'"));
  }
  const data = JSON.parse(html.match(/id="data">(\[.+?\])<\/script>/)![1]);
  assert.deepEqual(data[0].entry, fixture(0));
  assert.equal(data[0].action, "Open New Project");
});

test("review refuses ambiguous entries, unsafe filenames and injected identifiers", () => {
  for (const file of [
    "../../private.png",
    "/a.png",
    "file:///x.png",
    "https://a.png",
    "\\host\\path.png",
    "x%2fy.png",
    "a#fragment.png",
    "x?file.png",
    "z.png\n",
    "x.svg",
    "x\0.png",
  ])
    assert.throws(() => renderReview([{ ...fixture(0), file }]));
  assert.throws(() => renderReview([]));
  assert.throws(() => renderReview([fixture(0), fixture(0)]));
  assert.throws(() => renderReview([{ ...fixture(0), route: "</script>" }]));
  assert.throws(() => renderReview([{ ...fixture(0), caseId: "a/b" }]));
  assert.throws(() => renderReview([{ ...fixture(0), sha256: "invalid" }]));
  assert.throws(() => renderReview([fixture(-1)]));
  assert.throws(() => renderReview(Array.from({ length: 129 }, (_, i) => fixture(i))));
});

function pixels(width: number, height: number) {
  const image = new PNG({ width, height });
  image.data.fill(255);
  return PNG.sync.write(image);
}

async function download(page: Page) {
  const [file] = await Promise.all([page.waitForEvent("download"), page.click("#save")]);
  assert.equal(file.suggestedFilename(), "approved.json");
  return JSON.parse(await readFile(await file.path(), "utf8"));
}

const executablePath = [
  chromium.executablePath(),
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/chromium",
  "/usr/bin/google-chrome",
].find((path) => existsSync(path));

test(
  "review requires each approval, maps fitted drag positions to PNG pixels and rechecks all changed peers",
  {
    skip: !executablePath && "Install Chrome or Playwright Chromium for the local page smoke test.",
    timeout: 60000,
  },
  async (t) => {
    const folder = await mkdtemp(join(tmpdir(), "relay-approval-"));
    t.after(() => rm(folder, { recursive: true, force: true }));
    const rows = [0, 1, 2, 3].map(fixture);
    const html = join(folder, "review.html");
    await writeFile(html, renderReview(rows));
    for (const [i, row] of rows.entries()) {
      // Deliberately leave one PNG missing. It cannot be selected or approved.
      if (i !== 3) await writeFile(join(folder, row.file), pixels(i === 2 ? 400 : 1600, 800));
    }
    const browser = await chromium.launch({
      executablePath,
      headless: true,
      args: ["--disable-background-networking"],
    });
    t.after(() => browser.close());
    const page = await browser.newPage({ offline: true, viewport: { width: 1100, height: 760 } });
    page.setDefaultTimeout(8000);
    const errors: string[] = [];
    const allowed = new Set(
      [html, ...rows.map((row) => join(folder, row.file))].map((path) => pathToFileURL(path).href),
    );
    page.on("pageerror", (err) => errors.push(err.message));
    page.on("request", (req) => {
      if (!allowed.has(req.url())) errors.push("unexpected request");
    });
    await page.goto(pathToFileURL(html).href);
    const canvas = page.locator("#canvas");
    await canvas.waitFor();
    assert.ok(await page.isDisabled("#save"));
    const approve = page.locator("#approve");
    assert.equal(await approve.isChecked(), false);
    await approve.check();
    assert.deepEqual(await download(page), [rows[0]]);

    const box = (await canvas.boundingBox())!;
    assert.ok(box.width < 1600);
    await page.mouse.move(box.x + box.width * 0.75, box.y + box.height * 0.75);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.25);
    await page.mouse.up();
    assert.equal(await approve.isChecked(), false);
    assert.ok(await page.isDisabled("#save"));
    const preview = PNG.sync.read(await canvas.screenshot());
    const offset =
      4 * (Math.floor(preview.height / 2) * preview.width + Math.floor(preview.width / 2));
    assert.deepEqual([...preview.data.subarray(offset, offset + 4)], [45, 50, 59, 255]);
    await approve.check();
    const [drag] = await download(page);
    for (const [i, value] of [400, 200, 800, 400].entries()) {
      assert.ok(Math.abs(drag.masks[0][i] - value) < 5);
    }
    await page.click("#undo");
    assert.ok(await page.isDisabled("#save"));

    await page.click("#manual");
    for (const [id, value] of Object.entries({ x: 1550, y: 25, w: 60, h: 70 })) {
      await page.fill("#" + id, String(value));
    }
    await page.getByText("Add mask", { exact: true }).click();
    assert.match(await page.innerText("#bounds"), /1600 × 800/);
    await page.fill("#x", "15");
    await page.keyboard.press("Enter");
    await page.locator("#entry").waitFor({ state: "hidden" });
    await approve.check();
    for (let i = 0; i < 2; i++) {
      await page.click("#next");
      await canvas.waitFor();
      await approve.check();
    }
    await page.click("#next");
    await page.getByText(/Cannot display this capture/).waitFor();
    assert.ok(await approve.isDisabled());
    await page.locator("#list button").first().click();
    await page.click("#copy");
    await page.getByText(/1 other capture at/).waitFor();
    await page.click("#cancelBatch");
    assert.equal((await download(page)).length, 3);
    await page.click("#copy");
    await page.click("#apply");
    const masks = [[15, 25, 60, 70]];
    assert.deepEqual(await download(page), [{ ...rows[0], masks }, rows[2]]);
    await page.click("#advance");
    await canvas.waitFor();
    assert.equal(await approve.isChecked(), false);
    assert.equal(await page.innerText("#masks"), "1 mask");
    await approve.check();
    assert.deepEqual(await download(page), [{ ...rows[0], masks }, { ...rows[1], masks }, rows[2]]);
    await page.keyboard.press("Control+z");
    assert.equal(await approve.isChecked(), false);
    assert.equal(await page.innerText("#masks"), "0 masks");
    await page.mouse.move(box.x + 10, box.y + 10);
    await page.mouse.down();
    await page.mouse.move(box.x + 30, box.y + 30);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    assert.equal(await page.innerText("#masks"), "0 masks");
    for (let i = 0; i < 25; i++) {
      await page.mouse.move(box.x + 10 * i, box.y + 20);
      await page.mouse.down();
      await page.mouse.move(box.x + 10 * i + 6, box.y + 35);
      await page.mouse.up();
    }
    assert.equal(await page.innerText("#masks"), "24 masks");
    assert.ok(await page.isDisabled("#manual"));
    await approve.check();
    assert.equal((await download(page))[1].masks.length, 24);
    assert.deepEqual(errors, []);
  },
);
