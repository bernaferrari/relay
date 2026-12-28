import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test, type TestContext } from "node:test";
import { chromium, type Page } from "playwright-core";
import { hostPage } from "../src/host-view.js";
import type { HostSnapshot } from "../src/host-model.js";
import type { HostIncident } from "../src/host-incidents.js";

const now = Date.UTC(2026, 2, 21, 13, 46);
const marker = "<img src=/secret onerror=alert(1)>";
const id = "fa174c17-bcd6-4946-90b3-f9f067d4af38";
const empty: HostSnapshot = { now, workers: [], jobs: [] };
function sample(): HostSnapshot {
  return {
    now,
    workers: [
      {
        id: "studio-east",
        targets: ["macOS"],
        resources: ["lab-west"],
        seenAt: now - 3000,
        online: true,
        draining: false,
        jobId: id,
        index: 22,
      },
      {
        id: "studio-west",
        targets: ["macOS"],
        resources: ["account-b"],
        seenAt: now - 55000,
        online: false,
        draining: false,
        jobId: id,
        index: 19,
        quarantined: true,
      },
      {
        id: "qa-mini",
        targets: ["macOS", "Electron"],
        seenAt: now - 12000,
        online: true,
        draining: true,
      },
      { id: "qa-laptop", targets: ["macOS"], seenAt: now - 1000, online: true, draining: false },
      { id: "checkout", targets: ["iOS"], seenAt: null, online: false, draining: false },
    ],
    jobs: [
      {
        id,
        target: "macOS",
        createdAt: now - 3000000,
        deadline: now + 7200000,
        digest: "a".repeat(64),
        tests: 800,
        status: "running",
        shards: Array.from({ length: 40 }, (_, i) => ({
          index: i + 1,
          tests: 20,
          state: i === 18 ? "blocked" : i === 21 ? "running" : i < 21 ? "passed" : "queued",
          updatedAt: now - 3000,
          ...(i === 18
            ? { worker: "studio-west", reason: marker }
            : i < 22
              ? { worker: "studio-east" }
              : {}),
        })),
      },
      ...(["passed", "failed", "expired", "cancelled", "queued", "blocked"] as const).map(
        (status, i) => ({
          id: id.slice(0, -1) + i,
          target: i % 2 === 0 ? "Electron" : "iOS",
          tests: 30,
          createdAt: now - (i + 2) * 3600000,
          deadline: now + (1 - i) * 3600000,
          status,
          digest: "b".repeat(64),
          shards: [
            {
              index: 1,
              tests: 30,
              state: status === "expired" ? ("cancelled" as const) : status,
              updatedAt: now - 350000,
            },
          ],
        }),
      ),
    ],
  };
}

async function viewer(t: TestContext, initial: unknown) {
  let snapshot = initial,
    reads = 0;
  const unexpected: string[] = [];
  const server = createServer((req, res) => {
    if (req.method === "GET" && req.url === "/private/") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(hostPage());
    } else if (req.method === "GET" && req.url === "/private/snapshot") {
      reads++;
      if (req.headers.cookie || req.headers.authorization) unexpected.push("credentials");
      if (snapshot === null) res.writeHead(503).end("Private server failure");
      else res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(snapshot));
    } else {
      unexpected.push(req.method + " " + req.url);
      res.writeHead(404).end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const browser = await chromium.launch({ headless: true });
  t.after(async () => {
    await browser.close();
    assert.deepEqual(unexpected, []);
  });
  const origin = "http://127.0.0.1:" + address.port;
  const page = await browser.newPage({ viewport: { width: 1280, height: 930 } });
  page.on("pageerror", (error) => unexpected.push(error.message));
  page.on("console", (msg) => {
    if (msg.text().includes("Content Security Policy")) unexpected.push(msg.text());
  });
  page.on("request", (req) => {
    if (!req.url().startsWith(origin + "/private/")) unexpected.push(req.url());
  });
  await page.context().addCookies([{ name: "test", value: "not-a-token", url: origin }]);
  await page.clock.install({ time: new Date(now) });
  await page.goto(origin + "/private/");
  page.setDefaultTimeout(6500);
  return {
    page,
    reads: () => reads,
    async tick(value: unknown) {
      snapshot = value;
      await Promise.all([
        page.waitForResponse((r) => r.url() === origin + "/private/snapshot"),
        page.clock.fastForward(4000),
      ]);
    },
  };
}

async function noOverflow(page: Page, width: number) {
  await page.setViewportSize({ width, height: 880 });
  const bad = await page
    .locator("html,.wrap,.split,.panel-head,.detail,table,details,summary,article")
    .evaluateAll((els) =>
      els
        .filter((el) => el.scrollWidth > el.clientWidth + 1)
        .map((el) => [el.tagName, el.id, el.clientWidth, el.scrollWidth]),
    );
  assert.deepEqual(bad, [], "Unexpected overflow at " + width + " px");
}

test("workers link to held shards, retain filters on refresh and display diagnostic text safely", async (t) => {
  const data = sample();
  const { page, tick } = await viewer(t, data);
  await page.getByText("Live", { exact: true }).waitFor();
  assert.equal(await page.locator("#online").textContent(), "3");
  assert.equal(await page.locator("#ready").textContent(), "1");
  assert.equal(await page.locator("#queued").textContent(), "390");
  assert.equal(await page.locator("#attention").textContent(), "4");
  await page.getByText("On hold", { exact: true }).waitFor();
  await page.getByText("account-b", { exact: true }).waitFor();
  await page.getByRole("button", { name: "View studio-west assignment" }).click();
  await page.getByText(marker, { exact: true }).waitFor();
  assert.equal(await page.locator("img").count(), 0);
  assert.match((await page.locator(".warning").textContent()) ?? "", /last action/);
  const select = page.getByRole("combobox", { name: "Filter shards" });
  await select.focus();
  await select.selectOption("blocked");
  assert.equal(await page.locator("tbody tr").count(), 1);
  await tick({ ...data, now: now + 4000 });
  await page.getByText("13:46:04 UTC", { exact: true }).waitFor();
  assert.equal(await select.inputValue(), "blocked");
  assert.equal(await select.evaluate((el) => document.activeElement === el), true);
  await page.getByRole("button", { name: "To review" }).click();
  assert.equal(await page.locator("#runs summary").count(), 4);
  await page.getByRole("searchbox").fill("studio-west");
  assert.equal(await page.locator("#runs details").count(), 1);
  await page.getByRole("searchbox").fill("unmatched");
  await page.getByText("No matching runs").waitFor();
  await page.getByRole("searchbox").clear();
  await page.getByRole("button", { name: "Active", exact: true }).click();
  assert.equal(await page.locator("#runs details").count(), 2);
  await page.locator("summary").first().press("Enter");
  await page.locator(".detail").waitFor({ state: "hidden" });
});

test("a shared device stays unavailable while its previous worker is on hold", async (t) => {
  const data = sample();
  const owner = data.workers[1]!;
  const waiting = data.workers[3]!;
  waiting.resources = ["device-a", "account-b"];
  waiting.targets = ["Electron"];
  const { page, tick } = await viewer(t, data);
  await page.getByText("Waiting", { exact: true }).waitFor();
  await page.getByText("account-b is held by studio-west.").waitFor();
  assert.equal(await page.locator("#ready").textContent(), "0");
  await page.locator("summary").filter({ hasText: "Queued" }).press("Enter");
  await page.getByText("Waiting for shared resources").waitFor();
  delete owner.jobId;
  delete owner.index;
  owner.quarantined = false;
  await tick({ ...data, now: now + 4000 });
  await page.getByText("Ready", { exact: true }).waitFor();
  assert.equal(await page.locator("#ready").textContent(), "1");
  assert.equal(await page.getByText("Waiting for shared resources").count(), 0);
});

test("investigations retain review state and link to the latest run without exposing diagnostics", async (t) => {
  const data = sample();
  const issue: HostIncident = {
    id: "a".repeat(64),
    kind: "selector",
    target: "macOS",
    state: "passing",
    firstJob: "older-run",
    lastJob: data.jobs[1]!.id,
    occurrences: 3,
    affected: 12,
    owner: "desktop-team",
    possibleFlake: true,
    updatedAt: now,
  };
  const incidents = [
    { ...issue, privateMessage: marker },
    {
      ...issue,
      id: "b".repeat(64),
      kind: "setup",
      state: "open",
      possibleFlake: false,
      owner: undefined,
      lastJob: "retired-run",
    },
    {
      ...issue,
      id: "c".repeat(64),
      kind: "assertion",
      state: "resolved",
      possibleFlake: false,
      owner: "x".repeat(92),
      target: "y".repeat(100),
    },
  ];
  const { page, tick } = await viewer(t, { ...data, incidents });
  await page.getByRole("button", { name: "Investigations · 1 open" }).press("Enter");
  const rows = page.locator("#issues summary");
  assert.equal(await rows.count(), 3);
  assert.match(await rows.first().innerText(), /Unassigned/);
  await rows.first().press("Enter");
  assert.equal(await page.getByRole("button", { name: "View latest run" }).count(), 0);
  const filter = page.getByRole("combobox", { name: "Filter investigations" });
  await filter.selectOption("passing");
  await page.getByText("Possible flake").waitFor();
  assert.match(await rows.innerText(), /12 tests affected · 3 occurrences/);
  assert.match(await rows.innerText(), /desktop-team/);
  await rows.press("Enter");
  await page.getByText(/passed after failing on the same build/).waitFor();
  await page.getByText(issue.id, { exact: true }).focus();
  assert.equal(await page.evaluate(() => getSelection()?.toString()), issue.id);
  assert.equal((await page.locator("body").textContent())!.includes(marker), false);
  await tick({ ...data, incidents, now: now + 4000 });
  await page.getByText("13:46:04 UTC", { exact: true }).waitFor();
  assert.equal(await filter.inputValue(), "passing");
  assert.equal(await page.evaluate(() => getSelection()?.toString()), issue.id);
  for (const width of [1280, 981, 641, 390, 320]) await noOverflow(page, width);
  await page.getByRole("button", { name: "View latest run" }).press("Enter");
  await page.locator("#runs details[open]").getByText(issue.lastJob, { exact: true }).waitFor();
  await filter.selectOption("all");
  await noOverflow(page, 320);
  await tick(data);
  await page.locator("#investigations").waitFor({ state: "hidden" });
  assert.equal(await page.locator("#jump-issues").isVisible(), false);
});

test("read-only status handles long names, cancellation and mobile layouts in both themes", async (t) => {
  const data = sample();
  const { page, tick } = await viewer(t, data);
  await page.locator("summary").first().press("Enter");
  await page.locator(".detail").waitFor();
  for (const width of [1280, 981, 928, 768, 641, 490, 390, 320]) await noOverflow(page, width);
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  data.jobs[0]!.target = "a".repeat(94);
  data.workers[0]!.id = "b".repeat(85);
  data.workers[0]!.resources = ["x".repeat(72)];
  data.jobs[0]!.shards[0]!.worker = "c".repeat(90);
  await tick({ ...data, now: now + 4000 });
  await page.getByText(data.jobs[0]!.target, { exact: true }).first().waitFor();
  for (const width of [1280, 928, 768, 641, 390, 320]) await noOverflow(page, width);
});

test("no snapshot, stale snapshot, pause and recovery stay distinguishable", async (t) => {
  const { page, tick, reads } = await viewer(t, null);
  await page.getByText("Offline", { exact: true }).waitFor();
  assert.doesNotMatch(await page.locator("body").innerText(), /Private server failure/);
  assert.equal(await page.locator("#snapshot").isVisible(), false);
  await tick(empty);
  await page.getByText("No workers enrolled").waitFor();
  await page.getByText("No runs yet").waitFor();
  await tick({ now, workers: [], jobs: [{ shards: "invalid" }] });
  await page.getByText("Offline", { exact: true }).waitFor();
  assert.match(await page.getByRole("alert").innerText(), /Showing results from/);
  await page.getByText("No runs yet").waitFor();
  await page.getByRole("button", { name: "Pause updates" }).press("Enter");
  const held = reads();
  await page.clock.fastForward(12000);
  assert.equal(reads(), held);
  await page.getByText("Paused", { exact: true }).waitFor();
  await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/snapshot")),
    page.getByRole("button", { name: "Resume updates" }).click(),
  ]);
  await tick(sample());
  await page.getByText("Live", { exact: true }).waitFor();
  assert.equal(await page.getByRole("alert").isVisible(), false);
});

test("a mismatched build never inflates ready capacity and shows how to resume", async (t) => {
  const data = sample();
  const worker = data.workers[3]!;
  worker.targets = ["Electron"];
  worker.mismatch = true;
  const { page, tick } = await viewer(t, data);
  await page.getByText("Build mismatch", { exact: true }).waitFor();
  await page.locator("summary").filter({ hasText: "Queued" }).press("Enter");
  await page.getByText(/Check the project and build on the worker/).waitFor();
  assert.equal(await page.locator("#ready").textContent(), "0");
  worker.mismatch = false;
  await tick({ ...data, now: now + 4000 });
  await page.getByText("Ready", { exact: true }).waitFor();
  assert.equal(await page.locator("#ready").textContent(), "1");
});
