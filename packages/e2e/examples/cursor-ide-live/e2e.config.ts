import type { E2EConfig } from "e2e";
import attached from "../cursor-ide/e2e.config.ts";

export default { ...attached, timeout: 300_000 } satisfies E2EConfig;
