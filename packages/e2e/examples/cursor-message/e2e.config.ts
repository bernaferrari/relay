import type { E2EConfig } from "e2e";
import { embeddedDesktop } from "../../desktop/engine.ts";

export default {
  targets: [
    {
      name: "cursor",
      engine: embeddedDesktop({ attach: "interact" }),
      app: { bundleId: "com.todesktop.230313mzl4w4u92" },
    },
  ],
  workers: 1,
  retries: 0,
  cache: "off",
  output: ".relay/upstream",
} satisfies E2EConfig;
