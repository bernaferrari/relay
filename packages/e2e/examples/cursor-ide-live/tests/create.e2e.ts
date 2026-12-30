import { test } from "@e2e-dev/desktop";
import { expect } from "e2e";
import { journeys } from "../../cursor-ide/navigation.ts";
import { cursorUI, step } from "../../cursor-ide/ui.ts";
import { session } from "../session.ts";

test(journeys.create.title, async ({ screen }) => {
  const run = session("create");
  const ui = cursorUI(screen);
  await step("empty", async () => {
    await expect(ui.create).toBeVisible();
    await expect(ui.empty).toBeVisible();
    await expect(ui.projectName).toHaveValue("");
  });
  await step("nameProject", async () => {
    await ui.projectName.fill(run.project);
    await expect(ui.projectName).toHaveValue(run.project);
    await expect(ui.empty).toBeVisible();
  });
  await step("create", async () => {
    run.claim("create");
    await ui.create.tap();
    await expect(ui.create).toBeHidden();
    await expect(ui.button(run.project)).toBeVisible({ timeout: 15_000 });
    run.created();
  });
});
