import { randomBytes } from "node:crypto";
import { expect, type Screen } from "e2e";

export async function verifyMessage(screen: Screen) {
  await screen.getByRole("button", "New Chat").tap();
  await expect(screen.getByRole("textbox", "Prompt")).toHaveValue("");
  const scratch = screen.getByRole("combobox", "Start from scratch, select project");
  if (!(await scratch.isVisible())) {
    await screen.getByRole("combobox", /, select project$/).tap();
    await screen.getByText("Start from scratch", { exact: true }).first().tap();
  }
  await expect(scratch).toBeVisible();

  // Starting from scratch may switch the environment to Cloud.
  const local = screen.getByRole("button", "This Mac, select environment");
  if (!(await local.isVisible())) {
    await screen.getByRole("button", "Cloud, select environment").tap();
    await screen.getByRole("menuitem", "This Mac").tap();
  }
  await expect(local).toBeVisible();

  const reply = "RELAY_OK_" + randomBytes(6).toString("hex");
  const message = `Desktop message test. Reply with exactly ${reply} and nothing else. Do not use tools, access files, or make changes.`;
  const prompt = screen.getByRole("textbox", "Prompt");
  await expect(prompt).toHaveValue("");
  await prompt.fill(message);
  await expect(prompt).toHaveValue(message);
  await expect(scratch).toBeVisible();
  await expect(local).toBeVisible();
  const transcript = screen.getByRole("group", "Chat transcript");
  await expect(transcript).toBeHidden();
  await screen.getByRole("button", "Send message").tap();
  await expect(transcript.getByText(message, { exact: true })).toBeVisible({
    timeout: 15_000,
  });
  await expect(transcript.getByText(reply, { exact: true })).toBeVisible({
    timeout: 60_000,
  });
  await expect(transcript.getByRole("button", "Copy message")).toBeVisible({ timeout: 15_000 });
}
