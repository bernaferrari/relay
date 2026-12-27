import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "@e2e-dev/electron";
import { expect } from "e2e";
import { approveBrowserSignIn } from "@relay/e2e/browser-sign-in";
import { startIdentityService } from "../identity.ts";

test("Approve a browser sign-in and verify a local desktop reply", async ({
  app,
  screen,
  electron,
}) => {
  const identity = await startIdentityService();
  try {
    const message = `Hello ${randomBytes(8).toString("hex")}`;
    const signedOutRequest = () =>
      fetch(identity.origin + "/messages", { method: "POST", body: message });
    assert.equal((await signedOutRequest()).status, 401);
    await electron.launch({ env: { TEST_DESKTOP_URL: identity.desktopUrl } });
    await screen.getByRole("button", "Sign in").tap();
    await expect(screen.getByRole("heading", "Continue in your browser")).toBeVisible();
    await test.step("Approve the test account in a fresh browser", async () => {
      const handoffUrl = await electron.evaluate(() => Reflect.get(globalThis, "handoff"));
      await approveBrowserSignIn({
        handoffUrl,
        origin: identity.origin,
        session: identity.session,
        approveButton: "Continue as Relay QA",
        confirmationText: "Desktop connected",
      });
    });
    await expect(screen.getByRole("heading", "Welcome, Relay QA")).toBeVisible();
    await test.step("Send a message and verify a separate local reply", async () => {
      // Approval alone must not authorize unrelated clients on this Mac.
      assert.equal((await signedOutRequest()).status, 401);
      await screen.getByRole("textbox", "Message").fill(message);
      await screen.getByRole("button", "Send").tap();
      await expect(screen.getByRole("region", "You").getByText(message)).toBeVisible();
      await expect(
        screen.getByRole("region", "Local reply").getByText("Received " + message),
      ).toBeVisible();
    });
    await app.screenshot("Signed-in desktop and local reply");
  } finally {
    identity.close();
  }
});
