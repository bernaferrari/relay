import { createRequire } from "node:module";
import { resolve } from "node:path";
import { electron } from "@e2e-dev/electron";
import { defineConfig } from "e2e";

const requireDesktop = createRequire(resolve(import.meta.dirname, "../../../desktop/package.json"));

export default defineConfig({
  targets: [
    {
      name: "desktop",
      engine: electron({ executablePath: requireDesktop("electron") }),
      app: {
        appPath: process.env.RELAY_FLEET_ARTIFACT ?? resolve(import.meta.dirname, "main.cjs"),
      },
    },
  ],
  workers: 1,
  retries: 0,
  cache: "off",
  trace: "off",
  video: "off",
  output: ".relay/upstream",
  timeout: 60_000,
  assertionTimeout: 10_000,
});
