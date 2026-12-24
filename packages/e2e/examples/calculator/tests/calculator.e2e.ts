import { test } from "@e2e-dev/desktop";
import { expect } from "e2e";

test("Calculator shows the keypad", async ({ app, screen }) => {
  await app.open();
  await expect(screen.getByRole("button", "7")).toBeVisible();
  await app.screenshot("Calculator keypad");
});

test("Calculator adds two numbers", async ({ app, screen, desktop }) => {
  await app.open();
  await desktop.keyboard.press("Escape");
  await screen.getByRole("button", "7").tap();
  await screen.getByRole("button", "Add").tap();
  await screen.getByRole("button", "8").tap();
  await screen.getByRole("button", "Equals").tap();
  await expect(screen.getByText("15")).toBeVisible();
  await desktop.keyboard.press("Escape");
  await expect(screen.getByTestId("StandardInputView;value:0").getByText("0")).toBeVisible();
});
