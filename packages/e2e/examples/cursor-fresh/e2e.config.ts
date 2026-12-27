import type { E2EConfig } from "e2e";
import { embeddedDesktop } from "../../desktop/engine.ts";

export default {
  targets: [
    {
      name: "cursor",
      engine: embeddedDesktop(),
      app: { appPath: process.env.RELAY_FLEET_ARTIFACT ?? "/Applications/Cursor.app" },
    },
  ],
  workers: 1,
  cache: "off",
  retries: 0,
  assertionTimeout: 20000,
  output: ".relay/upstream",
} satisfies E2EConfig;
