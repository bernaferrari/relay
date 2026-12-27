import { resolve } from "node:path";
import { test as base } from "@e2e-dev/electron";
import { expect } from "e2e";
import type config from "../e2e.config.ts";

const test = base.extend<{}, {}, typeof config>({});

test.beforeEach(async ({ electron, screen, services }) => {
  await electron.launch({ env: { RELAY_URL: services.relay.url } });
  await expect(screen.getByRole("heading", "Tests")).toBeVisible();
});

test("Cancel import without trusting a folder", async ({ screen }) => {
  await screen.getByRole("button", "Import code tests").tap();
  await expect(screen.getByRole("button", "Trust project and open")).toBeDisabled();
  await screen.getByRole("textbox", "Project folder").fill(resolve("../cursor"));
  await screen.getByRole("button", "Cancel").tap();
  await expect(screen.getByRole("dialog")).toBeHidden();
  await expect(screen.getByRole("button", /^cursor\b/)).toBeHidden();
});

test("Run the local browser sign-in project from Relay Desktop", async ({ app, screen }) => {
  await screen.getByRole("button", "Import code tests").tap();
  await screen.getByRole("textbox", "Project folder").fill(resolve("../desktop-sign-in"));
  await screen.getByRole("button", "Trust project and open").tap();
  await screen.getByRole("button", "Run project").tap();
  const result = screen.getByRole("region", "e2e execution");
  await expect(result.getByText("Passed")).toBeVisible({ timeout: 45_000 });
  await expect(result.getByRole("link", /Approve a browser sign-in/)).toBeVisible();
  await expect(result.getByText("Evidence imported")).toBeVisible();
  await expect(result.getByText(/1 capture produced · 1 pending review/)).toBeVisible();
  await app.screenshot("Desktop sign-in result");
});

test("Inspect the source of a native macOS test", async ({ app, screen }) => {
  await screen.getByRole("button", "Import code tests").tap();
  await screen.getByRole("textbox", "Project folder").fill(resolve("../calculator"));
  await screen.getByRole("button", "Trust project and open").tap();
  await expect(screen.getByRole("button", "Run project")).toBeVisible();
  await app.screenshot("Desktop project");
  await screen
    .getByRole("listitem")
    .filter({ hasText: "Calculator adds two numbers" })
    .getByRole("button", "Source")
    .tap();
  await expect(screen.getByText(/desktop\.keyboard\.press/)).toBeVisible();
  await screen.getByRole("dialog", "tests/calculator.e2e.ts").getByRole("button", "Close").tap();
  await expect(screen.getByRole("button", "Run project")).toBeVisible();
});

test("Run one native test and find its result after reopening", async ({ app, screen }) => {
  await screen.getByRole("button", "Import code tests").tap();
  await screen.getByRole("textbox", "Project folder").fill(resolve("../calculator"));
  await screen.getByRole("button", "Trust project and open").tap();
  await screen
    .getByRole("listitem")
    .filter({ hasText: "Calculator adds two numbers" })
    .getByRole("button", "Run")
    .tap();
  await expect(screen.getByRole("region", "e2e execution").getByText("Passed")).toBeVisible({
    timeout: 45000,
  });
  await expect(screen.getByText("Results imported")).toBeVisible();
  await app.screenshot("Native test result");
  await screen.getByRole("button", "Close").tap();
  await screen.getByRole("searchbox", "Search tests").fill("adds two numbers");
  const project = screen.getByRole("button", /^calculator\b/i);
  await expect(project).toBeVisible();
  await expect(screen.getByText("1 test")).toBeVisible();
  await expect(screen.getByText("No matching tests")).toBeHidden();
  await app.screenshot("Code project search");
  await project.tap();
  const latest = screen.getByRole("link", /Open latest result for Calculator adds two numbers/);
  const recorded = screen
    .getByRole("region", "e2e execution")
    .getByRole("link", /Calculator adds two numbers/);
  await expect(latest).toBeVisible();
  await expect(recorded).toBeVisible();
});

test("Launch a fresh Cursor project from a compact Relay window", async ({
  app,
  screen,
  electron,
}) => {
  await electron.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]!.setSize(800, 560),
  );
  await screen.getByRole("button", "Import code tests").tap();
  await screen.getByRole("textbox", "Project folder").fill(resolve("../cursor-fresh"));
  await screen.getByRole("button", "Trust project and open").tap();
  await screen.getByRole("button", "Run project").tap();
  await expect(screen.getByRole("button", "Stop")).toBeVisible();
  await expect(screen.getByRole("button", "Run project")).toBeDisabled();
  await screen.getByRole("button", "Close").tap();
  await screen.getByRole("button", /^cursor-fresh\b/i).tap();
  await expect(screen.getByRole("button", "Run project")).toBeDisabled();
  await expect(screen.getByRole("region", "e2e execution").getByText("Passed")).toBeVisible({
    timeout: 45000,
  });
  await expect(screen.getByRole("link", /fresh Cursor profile/)).toBeVisible();
  await app.screenshot("Compact Cursor result");
});

test("Create and run a native Mac test from New test", async ({ screen, app }) => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const dir = await mkdtemp(resolve(tmpdir(), "relay-mac-app-"));
  try {
    await screen.getByText("New test").first().tap();
    await screen.getByRole("button", "Desktop").tap();
    await screen.getByRole("textbox", "App bundle ID or .app path").fill("com.apple.calculator");
    await screen.getByRole("textbox", "Visible label").fill("7");
    await screen.getByRole("textbox", "New project folder").fill(resolve(dir, "keypad"));
    await app.screenshot("New macOS test");
    await screen.getByRole("button", "Create test").tap();
    await expect(screen.getByText("Shows 7 on launch")).toBeVisible();
    await screen.getByRole("button", "Run project").tap();
    await expect(screen.getByRole("region", "e2e execution").getByText("Passed")).toBeVisible({
      timeout: 45000,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
