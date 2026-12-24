import { expect, test } from "e2e";

test("A fresh Cursor profile offers login and signup", async ({ app, screen }) => {
  await app.open();
  await expect(screen.getByRole("heading", "Your AI engineering teammate.")).toBeVisible();
  await expect(screen.getByRole("button", "Log In")).toBeEnabled();
  await expect(screen.getByRole("button", "Sign Up")).toBeEnabled();
});
