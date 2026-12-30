import { test } from "@e2e-dev/desktop";
import { expect } from "e2e";
import { journeys } from "../../cursor-ide/navigation.ts";
import { step } from "../../cursor-ide/ui.ts";
import { session } from "../session.ts";
import { conversation } from "../../cursor-ide/conversation.ts";

test(journeys.send.title, async ({ screen }) => {
  const run = session("send");
  const ui = conversation(screen, run);
  await step("projectReady", async () => {
    await ui.checkProject();
    await expect(ui.prompt).toHaveValue("");
    await expect(ui.request).toBeHidden();
    await expect(ui.reply).toBeHidden();
  });
  await step("projectCloud", async () => {
    await expect(ui.cloud).toBeVisible();
  });
  const submit = ui.send;
  await step("compose", async () => {
    await ui.prompt.fill(ui.promptText);
    await expect(ui.prompt).toHaveValue(ui.promptText);
    await ui.checkProject();
    await expect(ui.cloud).toBeVisible();
    await expect(submit).toBeVisible();
  });
  await step("send", async () => {
    run.claim("send");
    await submit.tap();
    await expect(ui.request).toBeVisible({ timeout: 30_000 });
  });
  await ui.verify(210_000);
});
