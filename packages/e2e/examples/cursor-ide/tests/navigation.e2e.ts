import { test } from "@e2e-dev/desktop";
import { expect } from "e2e";
import { journeys, type Route } from "../navigation.ts";
import { cursorUI, step } from "../ui.ts";

const cases = [
  journeys.cancel,
  journeys.workspace,
  journeys.cloud,
  journeys.local,
  journeys.blankProject,
  journeys.dismissPicker,
  journeys.dismissEnvironment,
  journeys.cloudReturn,
] as const;

for (const journey of cases) {
  test(journey.title, async ({ screen, desktop, app }) => {
    const ui = cursorUI(screen);
    const { menu, scratch, branch, platform, local } = ui;
    const repositories = ui.combo(/^Repositories: /);
    const systems = ["Ubuntu", "macOS", "Windows"];
    let selectedSystem: string | undefined;
    const temp = "Relay unsaved test project";
    const actions: Partial<Record<Route, () => Promise<void>>> = {
      newChat: ui.openChat,
      async draft() {
        await ui.readyForNavigation();
        await ui.button("New Project").tap();
        await expect(ui.projectName).toHaveValue("");
        await expect(screen.getByText("Optional", { exact: true })).toBeVisible();
        await expect(ui.create).toBeVisible();
      },
      async projectRepositories() {
        // A new project can inherit a repository even from a scratch chat.
        // Opening the chooser must never select a repository or submit the draft.
        await expect(ui.projectName).toHaveValue("");
        await expect(repositories).toBeEnabled();
        await repositories.tap();
        await expect(ui.create).toBeHidden();
        await expect(ui.projectName).toBeHidden();
        await expect(repositories).toBeVisible();
      },
      async leaveRepositories() {
        await expect(repositories).toBeVisible();
        await desktop.keyboard.press("Escape");
        await expect(ui.projectName).toHaveValue("");
        await expect(ui.create).toBeVisible();
        await expect(repositories).toBeVisible();
        await expect(ui.button("Close")).toBeEnabled();
      },
      async nameDraft() {
        await ui.projectName.fill(temp);
        await expect(ui.projectName).toHaveValue(temp);
        await expect(ui.create).toBeEnabled();
      },
      async cancel() {
        // A dirty project may open a second modal. Verify ownership before
        // closing, and only handle a confirmation produced by this action.
        const discard = ui.button("Discard Changes");
        await expect(ui.projectName).toHaveValue(temp);
        await expect(discard).toBeHidden();
        await ui.button("Close").tap();
        await expect(ui.create).toBeHidden();
        await expect(ui.button(/^(Discard Changes|New Project)$/).first()).toBeVisible();
        if (await discard.isVisible()) {
          await expect(screen.getByRole("heading", "Discard unsaved changes?")).toBeVisible();
          await expect(ui.button("Keep Editing")).toBeVisible();
          await expect(ui.button("New Project")).toBeHidden();
          await discard.tap();
        }
        await expect(discard).toBeHidden();
        await expect(ui.button("New Project")).toBeVisible();
        await expect(ui.button(temp)).toBeHidden();
      },
      async dismiss() {
        await expect(ui.projectName).toHaveValue("");
        await expect(ui.create).toBeVisible();
        await desktop.keyboard.press("Escape");
        await expect(ui.create).toBeHidden();
        await expect(ui.button("New Project")).toBeVisible();
      },
      async picker() {
        await ui.workspace.tap();
        await expect(ui.search).toBeVisible();
        await expect(ui.scratchOption).toBeVisible();
      },
      async reopenPicker() {
        await expect(scratch).toBeVisible();
        await scratch.tap();
        await expect(ui.search).toBeVisible();
        await expect(ui.scratchOption).toBeVisible();
      },
      async dismissPicker() {
        await expect(ui.search).toBeVisible();
        await desktop.keyboard.press("Escape");
        await expect(ui.search).toBeHidden();
        await expect(scratch).toBeVisible();
        await expect(branch).toBeHidden();
        await expect(ui.prompt).toHaveValue("");
      },
      async scratch() {
        await ui.chooseScratch();
        await expect(scratch).toBeVisible();
        await expect(branch).toBeHidden();
      },
      async openEnvironments() {
        await ui.environment.tap();
        await expect(menu("Cloud")).toBeVisible();
        await expect(menu("This Mac")).toBeVisible();
      },
      async revisitLocal() {
        await expect(local).toBeVisible();
        await local.tap();
        await expect(menu("This Mac")).toBeVisible();
        await expect(menu("Cloud")).toBeVisible();
      },
      async dismissEnvironment() {
        await expect(menu("Cloud")).toBeVisible();
        await desktop.keyboard.press("Escape");
        await expect(menu("Cloud")).toBeHidden();
        await expect(menu("This Mac")).toBeHidden();
        await expect(local).toBeVisible();
        await expect(platform).toBeHidden();
      },
      async cloudIsolation() {
        await expect(ui.cloud).toBeVisible();
        await expect(platform).toBeEnabled();
        await expect(scratch).toBeVisible();
        await expect(branch).toBeHidden();
        await expect(ui.prompt).toHaveValue("");
        await expect(ui.transcript).toBeHidden();
        await expect(ui.send).toBeHidden();
      },
      async useCloud() {
        await menu("Cloud").tap();
        await expect(ui.cloud).toBeVisible();
        await expect(platform).toBeVisible();
      },
      async platforms() {
        for (const name of systems) {
          if (await ui.button(name + ", select operating system").isVisible()) {
            selectedSystem = name;
            break;
          }
        }
        if (!selectedSystem) throw new Error("Unknown cloud platform");
        await platform.tap();
        for (const name of systems) await expect(menu(name)).toBeVisible();
      },
      async leavePlatforms() {
        await desktop.keyboard.press("Escape");
        await expect(menu("Ubuntu")).toBeHidden();
        await expect(ui.button(selectedSystem + ", select operating system")).toBeVisible();
      },
      async leaveCloud() {
        await ui.cloud.tap();
        await expect(menu("This Mac")).toBeVisible();
      },
      async useLocal() {
        await menu("This Mac").tap();
        await expect(local).toBeVisible();
        await expect(platform).toBeHidden();
        await expect(branch).toBeHidden();
      },
      async localIsolation() {
        await expect(scratch).toBeVisible();
        await expect(ui.prompt).toHaveValue("");
        await expect(ui.transcript).toBeHidden();
        await expect(ui.send).toBeHidden();
      },
    };
    for (const key of journey.steps) {
      const action = actions[key];
      if (!action) throw new Error("Only local routes are allowed in the repeatable suite.");
      await step(key, action, app);
    }
  });
}
