/** Exercise the real Fleet route, Relay API, coordinator and workers without a device or account. */
import assert from "node:assert/strict";
import { rehearsal } from "./fleet-web-rehearsal.mjs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createServer as createVite } from "vite";
import { resolveBrowserExecutable } from "../packages/core/src/browser/browser-executable.ts";

const root = join(import.meta.dirname, "..");
const { chromium } = createRequire(join(root, "packages/e2e/package.json"))("playwright-core");

async function serve(tmp, operator, cleanup) {
  // Set isolation before importing the server. None of the developer's fleet
  // credentials, extensions or device daemon state should affect this test.
  const inherited = { ...process.env };
  cleanup.defer(() => {
    for (const key of Object.keys(process.env)) if (!(key in inherited)) delete process.env[key];
    Object.assign(process.env, inherited);
  });
  for (const key of Object.keys(process.env))
    if (/^(RELAY_|AGENT_DEVICE_|VITE_)/u.test(key)) delete process.env[key];
  Object.assign(process.env, {
    RELAY_FLEET_OPERATOR: operator,
    RELAY_WORKSPACE_ROOT: tmp,
    RELAY_STATE_DIR: join(tmp, "state"),
    RELAY_RUNS_DIR: join(tmp, "runs"),
    AGENT_DEVICE_STATE_DIR: join(tmp, "agent-device"),
    RELAY_SKIP_BROWSER_WARMUP: "1",
    RELAY_SKIP_MAP_BACKFILL: "1",
  });
  const { startServer } = await import("../packages/server/src/index.ts");
  const relay = await startServer({ host: "127.0.0.1", port: 0 });
  cleanup.defer(() => relay.close());
  process.env.RELAY_URL = "http://127.0.0.1:" + relay.port;
  const { default: config } = await import("../packages/app/vite.config.ts");
  const vite = await createVite({
    ...config,
    configFile: false,
    envFile: false,
    cacheDir: join(tmp, "vite-cache"),
    server: { ...config.server, host: "127.0.0.1", port: 0, hmr: false },
    logLevel: "error",
  });
  cleanup.defer(() => vite.close());
  await vite.listen();
  return "http://127.0.0.1:" + vite.httpServer.address().port + "/#/devices";
}

test("Fleet manages a real failing rehearsal and removes controls for viewers and outages", async (t) => {
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  const { path, configured } = resolveBrowserExecutable();
  assert.ok(!configured || path, "RELAY_BROWSER_EXECUTABLE is not executable");
  const tmp = await mkdtemp(join(await realpath(tmpdir()), "relay-fleet-browser-"));
  cleanup.defer(() => rm(tmp, { recursive: true, force: true }));
  const trial = await rehearsal(tmp, cleanup);
  const url = await serve(tmp, trial.operator, cleanup);
  const browser = await chromium.launch({ headless: true, executablePath: path });
  cleanup.defer(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
  page.setDefaultTimeout(30000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const details = page.getByRole("region", { name: "Selection details" });
  const nav = (name) =>
    page.getByRole("navigation", { name: "Fleet views" }).getByRole("link", { name }).click();
  const dialog = page.getByRole("dialog");
  async function confirm(name, message) {
    await dialog.getByRole("button", { name, exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await page.getByText(message, { exact: true }).waitFor();
  }
  const ready = () => details.getByText("Ready", { exact: true }).waitFor();
  const noWorkerActions = async () => {
    assert.equal(await button("Pause worker").count(), 0);
    assert.equal(await button("Enable worker").count(), 0);
  };

  await page.goto(url);
  await page.getByRole("link", { name: "Fleet", exact: true }).click();
  await page.getByRole("heading", { name: "Fleet", exact: true }).waitFor();
  await nav("Investigations");
  await button("Assign owner").click();
  const owner = dialog.getByRole("textbox", { name: /Owner/u });
  await owner.fill("qa team");
  assert.equal(await button("Save owner").isEnabled(), false);
  await owner.fill("desktop-team");
  await confirm("Save owner", "Owner updated.");
  await details.getByText("desktop-team", { exact: true }).waitFor();

  await nav("Workers");
  await ready();
  await button("Pause worker").click();
  await confirm("Pause worker", "Worker set to pause.");
  await details.getByText("Paused", { exact: true }).waitFor();
  await button("Enable worker").click();
  await confirm("Enable worker", "Worker enabled.");
  await ready();

  // Relay rereads credentials on each request. Reload to prove the owner is
  // persisted on the coordinator and visible in a fresh viewer session.
  delete process.env.RELAY_FLEET_OPERATOR;
  process.env.RELAY_FLEET_VIEWER = trial.viewer;
  await page.reload();
  await page.getByText(/Live.*Read only/u).waitFor();
  await ready();
  await noWorkerActions();
  await nav("Investigations");
  await details.getByText("desktop-team", { exact: true }).waitFor();
  assert.equal(await button("Change owner").count(), 0);
  assert.equal(await button("Assign owner").count(), 0);

  delete process.env.RELAY_FLEET_VIEWER;
  process.env.RELAY_FLEET_OPERATOR = trial.operator;
  await button("Refresh fleet").click();
  await button("Change owner").waitFor();
  await nav("Workers");
  await button("Pause worker").waitFor();
  await trial.shutdown();
  await button("Refresh fleet").click();
  await page.getByRole("alert").getByText("Fleet status unavailable").waitFor();
  await ready();
  await noWorkerActions();
  assert.deepEqual(errors, []);
});
