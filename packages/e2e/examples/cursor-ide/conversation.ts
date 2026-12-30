import { expect, type Screen, type App } from "e2e";
import { cursorUI, step } from "./ui.ts";
import { challenge, projectName } from "./telemetry.ts";

export function conversation(screen: Screen, run: { id: string; project: string }, app?: App) {
  const ui = cursorUI(screen);
  const { prompt, answer } = challenge(run.id);
  const request = ui.transcript.getByText(prompt, { exact: true });
  const reply = ui.transcript.getByRole("group", "Agent").getByText(answer, { exact: true });
  const cloud = ui.combo("Run on Cloud");
  async function checkProject() {
    await expect(screen.getByRole("textbox", "Rename project")).toHaveValue(run.project);
    await expect(ui.transcript).toBeVisible();
    await expect(screen.getByRole("combobox", /^Branch /)).toBeHidden();
  }
  const verify = (timeout: number) =>
    step(
      "result",
      async () => {
        await expect(reply).toBeVisible({ timeout });
      },
      app,
    );
  return { ...ui, promptText: prompt, request, reply, cloud, checkProject, verify };
}

export async function reviewConversation(screen: Screen, id: string, app?: App) {
  // Direct e2e CLI launches can bypass Relay's per-journey mode check.
  // A covered renderer can expose the composer even while the old chat is visible.
  if (process.env.RELAY_E2E_BACKGROUND === "1") {
    throw Error(
      "Reopening a saved conversation needs a foreground window. Run without background mode.",
    );
  }
  const run = { id, project: projectName(id) };
  // challenge() validates the ID before any UI action. The review path only
  // opens a saved conversation and checks the request and the Agent reply.
  const ui = conversation(screen, run, app);
  await step(
    "newChat",
    async () => {
      await ui.openChat();
      await expect(ui.workspace).toBeVisible();
      await expect(screen.getByRole("textbox", "Rename project")).toBeHidden();
      await expect(ui.send).toBeHidden();
    },
    app,
  );
  await step(
    "reopenProject",
    async () => {
      // Resolve only the pinned project after reaching the blank composer.
      // A matching sidebar entry alone does not establish chat identity.
      const project = ui.button(run.project);
      await expect(project).toBeVisible();
      await expect(project).toBeEnabled();
      await ui.readyForNavigation();
      await project.tap();
      await ui.checkProject();
    },
    app,
  );
  await step(
    "reopenChat",
    async () => {
      await expect(ui.request).toBeVisible({ timeout: 20_000 });
    },
    app,
  );
  await ui.verify(30_000);
}
