import type { E2EConfig } from "e2e";
import welcome, { freshCursor } from "../cursor-fresh/e2e.config.ts";

export default {
  ...welcome,
  targets: [{ ...welcome.targets[0]!, engine: freshCursor(true) }],
  timeout: 420_000,
} satisfies E2EConfig;
