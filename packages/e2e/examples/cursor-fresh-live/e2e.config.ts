import type { E2EConfig } from "e2e";
import welcome from "../cursor-fresh/e2e.config.ts";

export default { ...welcome, timeout: 420_000 } satisfies E2EConfig;
