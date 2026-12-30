import { existsSync, readFileSync } from "node:fs";
import { test } from "@e2e-dev/desktop";
import { expect, type App, type Screen } from "e2e";
import { journeys } from "../navigation.ts";
import { challenge, projectName } from "../telemetry.ts";
import { cursorUI, step } from "../ui.ts";

async function sidebar(screen: Screen, app: App) {
  const ui = cursorUI(screen);
  await step(
    "sidebar",
    async () => {
      for (const title of ["New Chat", "New Project"]) {
        await expect(ui.button(title)).toBeVisible();
        await expect(ui.button(title)).toBeEnabled();
      }
    },
    app,
  );
  return ui;
}

// No menus or synthetic keystrokes. Keep the draft untouched if this Mac is
// being used for another task in the same app.
test(journeys.composer.title, async ({ screen, app }) => {
  const ui = await sidebar(screen, app);
  await step("newChat", ui.openChat, app);
  await step(
    "composerControls",
    async () => {
      for (const control of [ui.prompt, ui.workspace, ui.environment]) {
        await expect(control).toBeVisible();
        await expect(control).toBeEnabled();
      }
      await expect(ui.send).toBeHidden();
    },
    app,
  );
});
const pin = ".relay/review";
if (existsSync(pin)) {
  const id = readFileSync(pin, "utf8").trim();
  test(journeys.saved.title, async ({ screen, app }) => {
    challenge(id);
    const ui = await sidebar(screen, app);
    await step(
      "pinnedProject",
      async () => {
        const project = ui.button(projectName(id));
        await expect(project).toBeVisible();
        await expect(project).toBeEnabled();
      },
      app,
    );
  });
}
