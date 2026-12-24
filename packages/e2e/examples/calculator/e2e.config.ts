import type { E2EConfig } from "e2e";
import { desktop } from "@e2e-dev/desktop";

export default {
  targets: [{ name: "calculator", engine: desktop(), app: { bundleId: "com.apple.calculator" } }],
  workers: 1,
  cache: "off",
  output: ".relay/upstream",
} satisfies E2EConfig;
