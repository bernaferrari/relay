import type { E2EConfig } from "e2e";
import { embeddedDesktop } from "../../desktop/engine.ts";

export default {
  targets: [
    {
      name: "cursor",
      engine: embeddedDesktop({ attach: "read" }),
      app: { bundleId: "com.todesktop.230313mzl4w4u92" },
    },
  ],
  workers: 1,
  cache: "off",
  output: ".relay/upstream",
} satisfies E2EConfig;
