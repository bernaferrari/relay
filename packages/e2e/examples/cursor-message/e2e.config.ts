import type { E2EConfig } from "e2e";
import { cursorEngine } from "../cursor/engine.ts";

export default {
  targets: [
    {
      name: "cursor",
      engine: cursorEngine(true),
      app: { bundleId: "com.todesktop.230313mzl4w4u92" },
    },
  ],
  workers: 1,
  retries: 0,
  cache: "off",
  output: ".relay/upstream",
} satisfies E2EConfig;
