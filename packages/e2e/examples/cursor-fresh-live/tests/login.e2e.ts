import { expect, test } from "e2e";
import { verifyMessage } from "../../cursor/message.ts";

test("Sign in with a fresh profile, send a message and verify the reply", async ({
  app,
  screen,
}) => {
  await app.open();
  await screen.getByRole("button", "Log In").tap();
  await test.step("Complete sign-in in the browser and wait for the desktop session", async () => {
    await expect(screen.getByRole("button", "New Chat")).toBeVisible({ timeout: 300_000 });
  });
  await verifyMessage(screen);
});
