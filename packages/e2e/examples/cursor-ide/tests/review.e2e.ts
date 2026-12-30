import { existsSync, readFileSync } from "node:fs";
import { test } from "@e2e-dev/desktop";
import { expect } from "e2e";
import { challenge } from "../telemetry.ts";
import { cursorUI, step } from "../ui.ts";
import { journeys } from "../navigation.ts";
import { reviewConversation } from "../conversation.ts";

// A locally pinned demo adds the saved result to Relay's repeatable suite.
// No live phase, registration side effects, account names or repo paths.
const pin = ".relay/review";
if (existsSync(pin)) {
  const id = readFileSync(pin, "utf8").trim();
  test(journeys.reopen.title, async ({ screen, app }) => {
    await reviewConversation(screen, id, app);
  });

  test(journeys.freshAfterReview.title, async ({ screen, app }) => {
    await reviewConversation(screen, id, app);
    const ui = cursorUI(screen);
    const { prompt, answer } = challenge(id);
    await step(
      "leaveConversation",
      async () => {
        await ui.openChat();
        await expect(ui.workspace).toBeVisible();
        await expect(ui.send).toBeHidden();
        await expect(screen.getByText(prompt, { exact: true })).toBeHidden();
        await expect(screen.getByText(answer, { exact: true })).toBeHidden();
      },
      app,
    );
  });
}
