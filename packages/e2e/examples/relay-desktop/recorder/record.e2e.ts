import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { test as base } from "@e2e-dev/electron";
import { expect } from "e2e";
import type config from "../e2e.config.ts";

const test = base.extend<{}, {}, typeof config>({});

// Interactive acceptance test. Use physical clicks or CUA in Calculator when the panel appears.
test("Record Calculator actions and replay the reviewed project", async ({
  screen,
  electron,
  services,
  app,
}) => {
  const dir = await mkdtemp(resolve(tmpdir(), "relay-mac-record-"));
  const folder = resolve(dir, "addition");
  try {
    await electron.launch({ env: { RELAY_URL: services.relay.url } });
    await expect(screen.getByRole("heading", "Tests")).toBeVisible();
    await screen.getByText("New test").first().tap();
    await screen.getByRole("button", "Desktop").tap();
    await screen.getByRole("textbox", "App bundle ID or .app path").fill("com.apple.calculator");
    await screen.getByRole("combobox", "Control").tap();
    await screen.getByRole("option", "Text").tap();
    await screen.getByRole("textbox", "Visible label").fill("15");
    await screen.getByRole("textbox", "New project folder").fill(folder);
    await app.screenshot("Start recording");
    console.log("Click Record in Relay.");
    await expect(screen.getByText(/Recording · 0/)).toBeVisible({ timeout: 60000 });
    console.log("In Calculator press Escape, click 7 + 8 =. Relay stops recording automatically.");
    await expect(screen.getByText(/Recording · 5/)).toBeVisible({ timeout: 75000 });
    await screen.getByRole("button", "Stop recording").tap();
    await app.screenshot("Review actions");
    await screen.getByText("Preview E2E and CUA code").tap();
    await screen.getByRole("button", "CUA").tap();
    await expect(screen.getByText(/await cua\.getApp/)).toBeVisible();
    await screen.getByRole("button", "Save recording").tap();
    await expect(screen.getByText("Verify 15 after recorded actions")).toBeVisible();
    const cua = await readFile(resolve(folder, "replay.cua.js"), "utf8");
    if (!cua.includes('"Seven"') || !cua.includes('"15"'))
      throw new Error("Missing recorded action or assertion");
    await screen.getByRole("button", "Run project").tap();
    await expect(screen.getByRole("region", "e2e execution").getByText("Passed")).toBeVisible({
      timeout: 45000,
    });
    await app.screenshot("Recording result");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
