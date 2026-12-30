import { lstatSync, readFileSync } from "node:fs";
import type { App } from "e2e";
import type { Route } from "./navigation.ts";

// An explicit command-line setting takes precedence over the machine-local
// pin. A pin is useful when launching through a long-running Relay service.
export function captureEnabled(setting: string | undefined, pin: string, requested?: string) {
  if (requested === "1") {
    if (setting !== undefined && setting !== "1")
      throw Error(
        "Step screenshots were requested but RELAY_IDE_CAPTURE disables them on this worker.",
      );
    return true;
  }
  if (setting !== undefined) return setting === "1";
  const stat = lstatSync(pin, { throwIfNoEntry: false });
  return Boolean(
    stat?.isFile() && stat.size <= 16 && readFileSync(pin, "utf8").trim() === "window",
  );
}

// A covered renderer may keep its last visible surface even after the AX
// state advances. A machine-local screenshot pin never follows a background run.
export const windowCapture =
  process.env.RELAY_E2E_BACKGROUND !== "1" &&
  captureEnabled(
    process.env.RELAY_IDE_CAPTURE,
    ".relay/capture",
    process.env.RELAY_E2E_CAPTURE_STEPS,
  );

// Called inside test.step, so the screenshot is a child of the correct step
// even when it has the same route key as an earlier visit to this screen.
export async function withEvidence(
  key: Route,
  action: () => Promise<void>,
  app?: Pick<App, "screenshot">,
) {
  try {
    await action();
  } catch (failure) {
    // Preserve the original failure even if the window closed or capture was
    // withheld. No action is ever retried to produce an image.
    if (app) await app.screenshot(key).catch(() => undefined);
    throw failure;
  }
  if (app) await app.screenshot(key);
}
