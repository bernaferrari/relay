import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { request } from "node:http";
import { createServer } from "node:https";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { agentConfig, enroll, supervise } from "../packages/e2e/src/host-agent.ts";
import { readCredentials } from "../packages/e2e/src/host-config.ts";
import { hostClient } from "../packages/e2e/src/host-http.ts";
import { rehearsalTarget } from "../packages/e2e/src/fleet-plan.ts";
import test from "node:test";
import AxeBuilder from "@axe-core/playwright";
import { resolveBrowserExecutable } from "../packages/core/src/browser/browser-executable.ts";
import { startFleetWeb } from "../packages/server/src/fleet-web/gateway.ts";
import { identityFixture } from "../packages/server/src/fleet-web/identity-fixture.test-helper.ts";
import { rehearsal } from "./fleet-web-rehearsal.mjs";

const root = join(import.meta.dirname, "..");
const { chromium } = createRequire(join(root, "packages/e2e/package.json"))("playwright-core");
const assets = join(root, "packages/app/out/fleet");

// Exercise Secure cookies, real HTTPS redirects, the production bundle and SSE.
// Only the two identity providers are simulated. Never contact external issuers.
async function hosted(tmp, credential, cleanup) {
  const mock = await identityFixture();
  const cert = join(tmp, "cert.pem"),
    key = join(tmp, "key.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      key,
      "-out",
      cert,
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
    ],
    { stdio: "ignore" },
  );
  const proxy = createServer(
    { key: await readFile(key), cert: await readFile(cert) },
    (req, res) => {
      const upstream = request(
        {
          host: "127.0.0.1",
          port: web.port,
          path: req.url,
          method: req.method,
          headers: req.headers,
        },
        (response) => {
          // Handle only the outbound authorization redirect here, before the
          // browser follows it. The browser still receives both real cookies.
          const target = response.headers.location;
          if (target?.startsWith("https://")) {
            const p = [mock.google, mock.okta].find((provider) =>
              target.startsWith(provider.issuer + "/authorize?"),
            );
            assert.ok(p);
            const claims =
              p.id === "google"
                ? { email: "admin@example.test", email_verified: true, hd: "example.test" }
                : { groups: ["QA"] };
            response.headers.location =
              origin + "/auth/callback/" + p.id + "?" + mock.authorize(target, claims);
          }
          res.writeHead(response.statusCode, response.headers);
          response.pipe(res);
        },
      );
      res.on("close", () => upstream.destroy());
      upstream.on("error", () => res.destroy());
      req.pipe(upstream);
    },
  );
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  cleanup.defer(() => {
    proxy.close();
    proxy.closeAllConnections();
  });
  const origin = "https://127.0.0.1:" + proxy.address().port;
  let offset = 0;
  const web = await startFleetWeb({
    now: () => Date.now() + offset,
    assets,
    port: 0,
    transport: mock.transport,
    audit: () => {},
    config: {
      credential,
      access: "operator",
      workspace: "Quality Engineering",
      origin,
      providers: [
        {
          ...mock.google,
          rules: [
            ...mock.google.rules,
            { role: "admin", email: "admin@example.test", permissions: ["desktop"] },
          ],
        },
        mock.okta,
      ],
      desktopGateways: [1, 2].map((index) => ({
        worker: "mac-" + index,
        url: "https://desktop.example.test/macs/mac-" + index,
      })),
    },
  });
  cleanup.defer(() => web.close());
  return {
    origin,
    expire: () => {
      offset += 9 * 60 * 60 * 1000;
    },
  };
}
async function check(page, label) {
  // Check settled contrast. During the open transition, a dialog's opacity
  // would blend its foreground with the page behind it.
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(requestAnimationFrame);
    const finite = document
      .getAnimations()
      .filter((animation) => Number.isFinite(animation.effect?.getComputedTiming().endTime));
    await Promise.allSettled(finite.map((animation) => animation.finished));
  });
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    true,
    label,
  );
  if (process.env.FLEET_WEB_PROOF)
    await page.screenshot({ path: join(process.env.FLEET_WEB_PROOF, label + ".png") });
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  const errors = violations.map((v) => [
    v.id,
    v.nodes.slice(0, 3).map((node) => [node.target, node.failureSummary]),
  ]);
  assert.deepEqual(errors, [], label);
}

test("Web sign-in, tracked rerun, live viewer, investigation and offline controls", async (t) => {
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  const tmp = await mkdtemp(join(await realpath(tmpdir()), "relay-web-browser-"));
  cleanup.defer(() => rm(tmp, { recursive: true, force: true }));
  const trial = await rehearsal(tmp, cleanup, true);
  assert.ok(trial.url);
  const demo = await fetch(trial.url + "/api/session");
  assert.equal((await demo.json()).user.role, "admin");
  assert.ok((await (await fetch(trial.url)).text()).includes("<title>Relay Fleet</title>"));
  const host = await hosted(tmp, trial.operator, cleanup);
  const local = await startFleetWeb({
    assets,
    port: 0,
    config: { credential: trial.viewer, access: "viewer", workspace: "Local Fleet" },
  });
  cleanup.defer(() => local.close());
  const { path, configured } = resolveBrowserExecutable();
  assert.ok(!configured || path);
  const browser = await chromium.launch({ executablePath: path, headless: true });
  cleanup.defer(() => browser.close());
  const errors = [];
  const newPage = async () => {
    const context = await browser.newContext({
      viewport: { width: 1200, height: 850 },
      ignoreHTTPSErrors: true,
      colorScheme: "light",
    });
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    if (process.env.FLEET_WEB_PROOF)
      page.on("response", (r) => {
        if (r.status() >= 300) console.log(new URL(r.url()).pathname, r.status());
      });
    page.setDefaultTimeout(20000);
    return page;
  };
  const page = await newPage();
  const viewer = await newPage();
  if (process.env.FLEET_WEB_PROOF)
    cleanup.defer(async () => {
      for (const [i, p] of [page, viewer].entries())
        if (!(await p.getByText(/Pairing code ·/).count()))
          await p
            .screenshot({ path: join(process.env.FLEET_WEB_PROOF, "last" + i + ".png") })
            .catch(() => {});
    });
  const button = (name, p = page) => p.getByRole("button", { name, exact: true });
  const details = (p) => p.getByRole("region", { name: "Selection details" });
  const nav = (name, p = page) =>
    p.getByRole("navigation", { name: "Fleet views" }).getByRole("link", { name }).click();
  const dialog = page.getByRole("dialog");
  async function confirm(name) {
    await dialog.getByRole("button", { name, exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
  }

  await page.goto(host.origin + "/fleet?view=runs&item=rehearsal");
  const google = page.getByRole("link", { name: "Continue with Google Workspace" });
  await google.waitFor();
  await check(page, "sign-in");
  await google.click();
  await button("Account · Administrator").waitFor();
  await button("Rerun all (20)").waitFor();
  assert.equal(new URL(page.url()).searchParams.get("item"), "rehearsal");
  await check(page, "runs");
  const stream = viewer.waitForResponse(local.origin + "/api/live");
  await viewer.goto(local.origin);
  assert.equal((await stream).headers()["content-type"], "text/event-stream");
  await viewer.getByText(/Live.*Read only/u).waitFor();
  assert.equal(await button("Rerun all (20)", viewer).count(), 0);
  assert.equal(await button("Rerun failures (1)", viewer).count(), 0);
  await viewer
    .getByRole("button", { name: /View results for batch/ })
    .first()
    .click();
  await details(viewer)
    .getByText(/Match test IDs/)
    .waitFor();
  await details(viewer)
    .locator("code")
    .filter({ hasText: /^[a-f0-9]{64}$/ })
    .first()
    .waitFor();
  await details(viewer).locator("code").first().scrollIntoViewIfNeeded();
  await check(viewer, "results");
  assert.equal(await button("Inspect test", viewer).count(), 0);
  assert.equal(await button("Audit log", viewer).count(), 0);
  await details(page).getByText("19 passed", { exact: true }).waitFor();
  await button("Rerun all (20)").click();
  await confirm("Go back");
  await button("Rerun failures (1)").click();
  await confirm("Rerun failures");
  await page.waitForURL((url) => url.searchParams.get("item")?.startsWith("rerun-"));
  const rerun = new URL(page.url()).searchParams.get("item");
  const activity = details(page).getByText("Run activity", { exact: true });
  await activity.click();
  await details(page)
    .getByText(/Batch failed/)
    .first()
    .waitFor({ timeout: 90000 });
  await activity.click();
  await details(page).getByRole("heading", { name: "Rerun of rehearsal" }).scrollIntoViewIfNeeded();
  await details(page).getByText("Failed", { exact: true }).first().waitFor();
  await viewer.getByTitle(rerun, { exact: true }).first().waitFor();
  await details(page)
    .getByText(/covers previous failures/)
    .waitFor();
  assert.equal(await details(page).getByText("19 passed", { exact: true }).count(), 0);
  await details(page).getByText("1 needs review", { exact: true }).waitFor();
  await check(page, "rerun");
  await page
    .getByRole("button", { name: /View results for batch/ })
    .first()
    .click();
  await button("Inspect test").first().click();
  await dialog.getByRole("heading", { name: "Test evidence" }).waitFor();
  await dialog.getByText("Recent history").waitFor();
  await button("Compare").first().click();
  await dialog.getByText("Execution timeline", { exact: true }).nth(1).waitFor();
  assert.equal(await dialog.getByText("No steps were recorded for this attempt.").count(), 0);
  await check(page, "evidence");
  await page.setViewportSize({ width: 375, height: 812 });
  await check(page, "mobile-evidence");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 1200, height: 850 });
  await nav("Investigations");
  await button("Assign owner").click();
  await dialog.getByRole("textbox", { name: /Owner/ }).fill("desktop-team");
  await confirm("Save owner");
  await nav("Investigations", viewer);
  await details(viewer).getByText("desktop-team", { exact: true }).waitFor();
  await nav("Workers");
  await nav("Workers", viewer);
  await button("Pause worker").click();
  await confirm("Pause worker");
  await details(viewer).getByText("Paused", { exact: true }).waitFor();
  assert.equal(await button("Enable worker", viewer).count(), 0);
  assert.equal(await button("Open desktop", viewer).count(), 0);
  await button("Open desktop").waitFor();
  const desktop = await page.context().newPage();
  let visits = 0;
  await desktop.route("**/*", async (route) => {
    const req = route.request();
    if (new URL(req.url()).origin === host.origin) return route.continue();
    assert.match(req.url(), /^https:\/\/desktop\.example\.test\/macs\/mac-[12]$/);
    assert.equal(req.headers().referer, undefined);
    assert.equal(req.headers().cookie, undefined);
    visits++;
    return route.fulfill({ contentType: "text/html", body: "<p>Company gateway fixture</p>" });
  });
  await desktop.goto(page.url());
  await button("Open desktop", desktop).click();
  await button("Continue to gateway", desktop).waitFor();
  await check(desktop, "desktop-handoff");
  assert.equal(visits, 0);
  await button("Continue to gateway", desktop).click();
  await desktop.getByText("Company gateway fixture").waitFor();
  assert.equal(visits, 1);
  await desktop.close();
  await details(page).getByText("Paused", { exact: true }).waitFor();
  await button("Pair Mac").click();
  await button("Create pairing code").waitFor();
  await check(page, "pair");
  await confirm("Cancel");
  await button("Enable worker").click();
  await confirm("Enable worker");
  // Pair the paused second Mac. Only the agent prepares a release. The old
  // rehearsal worker has already drained and must never restart with its old key.
  await page.getByText("mac-2", { exact: true }).first().click();
  await button("Pause worker").click();
  await confirm("Pause worker");
  await button("Pair Mac").click();
  await button("Create pairing code").click();
  const token = dialog.locator("code").filter({ hasText: /^[a-zA-Z0-9_-]{43}$/ });
  const code = await token.innerText();
  await confirm("Done");
  assert.equal(await token.count(), 0);
  const credential = join(tmp, "paired.json");
  const coordinator = (await readCredentials(trial.operator)).url;
  await enroll(coordinator, "mac-2", code, credential);
  const profiles = ["stable", "candidate"].map((id, i) => {
    const host = join(dirname(dirname(trial.operator)), "host-" + (i + 1));
    return {
      id,
      checkout: root,
      project: join(host, "suite"),
      artifact: join(host, "Offline.app"),
      target: rehearsalTarget,
      directory: join(host, "receipts"),
      isolation: "workspace",
    };
  });
  const agent = agentConfig({ trust: "trusted-project", initial: "stable", credential, profiles });
  const abort = new AbortController();
  const watching = supervise(
    agent,
    hostClient(await readCredentials(credential)),
    abort.signal,
    undefined,
    500,
  );
  cleanup.defer(async () => {
    abort.abort();
    await watching;
  });
  await button("candidate").click();
  await confirm("Switch release");
  await details(page).getByText("candidate", { exact: true }).and(page.locator("strong")).waitFor();
  await check(page, "releases");
  await button("Enable worker").click();
  await confirm("Enable worker");
  await details(page).getByText("Ready", { exact: true }).waitFor({ timeout: 60000 });
  await button("Pause worker").click();
  await confirm("Pause worker");
  await button("Pair another Mac").waitFor({ timeout: 60000 });
  await button("Audit log").click();
  await dialog.getByLabel("Search audit log").fill("rerun");
  await dialog.getByText(/rerun/i).first().waitFor();
  await check(page, "audit");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await button("Use dark theme").click();
  await page.setViewportSize({ width: 375, height: 812 });
  await check(page, "mobile-workers");
  await button("Account · Administrator").click();
  await button("Sign out").click();
  await google.waitFor();
  assert.equal(await page.getByRole("alert").count(), 0);
  await check(page, "mobile-sign-in");
  await page.getByRole("link", { name: "Continue with Okta" }).click();
  await button("Account · Operator").waitFor();
  assert.equal(await button("Audit log").count(), 0);
  assert.equal(await button("Pair Mac").count(), 0);
  await nav("Runs");
  await page.getByTitle(rerun, { exact: true }).first().click();
  await button("Rerun tests").waitFor();
  await check(page, "mobile-runs");
  await nav("Workers");
  await page.getByText("mac-1", { exact: true }).first().click();
  await details(page).getByText("Ready", { exact: true }).waitFor();
  assert.equal(await button("Pause worker").count(), 0);
  abort.abort();
  await watching;
  await trial.shutdown();
  await page.getByText("Fleet status unavailable").waitFor();
  await nav("Runs");
  await page.getByTitle(rerun, { exact: true }).first().click();
  assert.equal(await button("Rerun tests").count(), 0);
  host.expire();
  await google.waitFor();
  await page
    .getByRole("alert")
    .getByText(/Your session ended/)
    .waitFor();
  assert.equal(await details(page).count(), 0);
  assert.deepEqual(errors, []);
});
