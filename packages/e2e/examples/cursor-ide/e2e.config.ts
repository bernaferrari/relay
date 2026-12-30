import type { E2EConfig } from "e2e";
import attached from "../cursor-message/e2e.config.ts";
import { embeddedDesktop } from "../../desktop/engine.ts";
import { windowCapture } from "./capture.ts";

const background = process.env.RELAY_E2E_BACKGROUND === "1";

export default {
  ...attached,
  targets:
    windowCapture || background
      ? attached.targets.map((target) => ({
          ...target,
          engine: embeddedDesktop({
            attach: "interact",
            capture: windowCapture ? "window" : undefined,
            background: background || undefined,
          }),
        }))
      : attached.targets,
  timeout: 180_000,
  actionTimeout: 30_000,
  assertionTimeout: 30_000,
} satisfies E2EConfig;
