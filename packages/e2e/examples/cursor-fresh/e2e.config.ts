import type { E2EConfig } from "e2e";
import { freshCursor } from "./engine.ts";
export { freshCursor };

export default {
  targets: [
    { name: "cursor", engine: freshCursor(), app: { appPath: "/Applications/Cursor.app" } },
  ],
  workers: 1,
  cache: "off",
  retries: 0,
  assertionTimeout: 20000,
  output: ".relay/upstream",
} satisfies E2EConfig;
