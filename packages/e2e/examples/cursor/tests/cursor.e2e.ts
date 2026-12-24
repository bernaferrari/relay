import { expect, test } from "e2e";

test("Cursor exposes its chat and search controls", async ({ screen }) => {
  await expect(screen.getByRole("button", "New Chat")).toBeVisible();
  await expect(screen.getByRole("button", "Search")).toBeVisible();
});
