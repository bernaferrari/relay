import { createRequire } from "node:module";
import { resolve } from "node:path";
import { electron } from "@e2e-dev/electron";
import { defineConfig } from "e2e";

const requireDesktop = createRequire(resolve("../../../desktop/package.json"));

export default defineConfig({
  targets: [
    {
      name: "desktop",
      engine: electron({ executablePath: requireDesktop("electron") }),
      app: { appPath: resolve("main.cjs") },
    },
  ],
  workers: 1,
  cache: "off",
  retries: 0,
  output: ".relay/upstream",
  timeout: 120_000,
  assertionTimeout: 15_000,
});
