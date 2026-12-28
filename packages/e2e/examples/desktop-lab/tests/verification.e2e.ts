import assert from "node:assert/strict";
import { test } from "@e2e-dev/electron";
import { expect } from "e2e";
import { labStatus, verifyLabSms } from "@relay/e2e/qa-lab";
import { startDesktopLab } from "../lab.ts";

for (const valid of [true, false]) {
  const name = valid ? "Sign in with a confirmed lab SMS" : "Reject an incorrect lab fixture";
  test(name, async ({ screen, electron }) => {
    const lab = await startDesktopLab();
    try {
      await electron.launch({ env: { RELAY_LAB_DESKTOP_URL: lab.desktopUrl } });
      const account = screen.getByRole("heading", "My account");
      const failed = screen.getByRole("heading", "Verification failed");
      const field = screen.getByRole("textbox", "Verification code");
      await expect(screen.getByRole("heading", "Sign in")).toBeVisible();
      const verification = verifyLabSms(
        {
          alias: lab.alias,
          timeoutMs: 15_000,
          request: async () => {
            await screen.getByRole("button", "Request test SMS").tap();
            await expect(field).toBeVisible();
          },
          enter: async (fixture, assertActive) => {
            await field.tap();
            // insertText reports only the character count. Keep the masked
            // value out of step names, assertion diagnostics and screenshots.
            const wrong = fixture.startsWith("0") ? "1" : "0";
            assertActive();
            await electron.keyboard.insertText(valid ? fixture : wrong + fixture.slice(1));
            assertActive();
            await screen.getByRole("button", "Verify").tap();
            await expect(valid ? account : failed).toBeVisible();
          },
          signedIn: () => account.isVisible(),
        },
        { worker: lab.worker },
      );
      if (valid) await verification;
      else {
        await assert.rejects(verification, /signed-in control did not appear/);
        assert.equal(await account.isVisible(), false);
      }
      assert.deepEqual(await labStatus(lab.worker), { active: 0, queued: 0, pending: 0 });
    } finally {
      await lab.close();
    }
  });
}
