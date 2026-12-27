import { resolve } from "node:path";
import { test as base } from "@e2e-dev/electron";
import { expect } from "e2e";
import type config from "../e2e.config.ts";
const test = base.extend<{}, {}, typeof config>({});

test("Run a real sign-in and chat through Relay Desktop", async ({
  electron,
  services,
  screen,
  app,
}) => {
  const recording = process.env.RELAY_RECORDED_CHAT;
  await electron.launch({ env: { RELAY_URL: services.relay.url } });
  await screen.getByRole("button", "Import code tests").tap();
  await screen
    .getByRole("textbox", "Project folder")
    .fill(resolve(recording || "../cursor-fresh-live"));
  await screen.getByRole("button", "Trust project and open").tap();
  await screen.getByRole("button", "Run project").tap();
  const result = screen.getByRole("region", "e2e execution");
  await expect(result.getByRole("button", "Stop")).toBeVisible();
  await expect(
    result.getByRole(
      "link",
      recording ? /Sign in, send the recorded message/ : /Sign in with a fresh profile/,
    ),
  ).toBeVisible({
    timeout: 440_000,
  });
  await expect(result.getByText("Passed")).toBeVisible();
  await app.screenshot("Verified desktop sign-in and reply");
});
