import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { test as base } from "@e2e-dev/electron";
import { expect } from "e2e";
import type config from "../e2e.config.ts";

const test = base.extend<{}, {}, typeof config>({});

// Exercise review and project creation without a global input monitor, a model
// or an account. The generated project itself checks the native Calculator UI.
test("Author desktop steps, append a launch check and run both cases", async ({
  app,
  electron,
  screen,
  services,
}) => {
  const dir = await mkdtemp(resolve(tmpdir(), "relay-authoring-"));
  const project = resolve(dir, "arithmetic");
  const button = (label: string) => screen.getByRole("button", label, { exact: true });
  const fill = (label: string, text: string) =>
    screen.getByRole("textbox", label, { exact: true }).fill(text);
  try {
    await electron.launch({ env: { RELAY_URL: services.relay.url } });
    await electron.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.setSize(1360, 960),
    );
    await expect(screen.getByRole("heading", "Tests")).toBeVisible();
    await screen.getByText("New test").first().tap();
    await button("Desktop").tap();
    await fill("App bundle ID or .app path", "com.apple.calculator");
    await fill("Visible label", "7");
    await fill("New project folder", project);
    await button("Add click").tap();
    await fill("Step 1 label", "7");
    await button("Add key").tap();
    await screen.getByRole("combobox", "Step 2 key").tap();
    await screen.getByRole("option", "Escape").tap();
    await button("Move step 2 up").tap();
    for (const [index, name] of ["Add", "8", "Equals"].entries()) {
      await button("Add click").tap();
      await fill(`Step ${index + 3} label`, name);
    }
    await button("Add check after").tap();
    await expect(button("Save recording")).toBeDisabled();
    await fill("Step 6 label", "15");
    await fill("Test name (optional)", "Seven plus eight");
    await screen.getByRole("checkbox", "Record another test here after saving").tap();
    await button("Done").tap();
    await app.screenshot("Review desktop actions and check");
    await button("Save recording").tap();
    await expect(button("View project")).toBeVisible();
    const file = resolve(project, "tests/launch.e2e.ts");
    const first = await readFile(file, "utf8");
    if (
      !first.includes('keyboard.press("Escape")') ||
      !first.includes('getByText("15", { exact: true })')
    )
      throw Error("Expected the reviewed key and exact answer in the generated case");
    await fill("Visible label", "8");
    await button("Trust and add test").tap();
    await expect(screen.getByText("2 test cases")).toBeVisible();
    if (
      (await readFile(file, "utf8")) !== first ||
      (await readdir(resolve(project, "tests"))).length !== 2
    )
      throw Error("Appending a test must preserve the first case");
    await button("Run project").tap();
    const result = screen.getByRole("region", "e2e execution");
    await expect(result.getByText("Passed")).toBeVisible({ timeout: 60000 });
    await expect(result.getByRole("link", /Seven plus eight/)).toBeVisible();
    await expect(result.getByRole("link", /Shows 8 on launch/)).toBeVisible();
    await app.screenshot("Both desktop tests passed");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
