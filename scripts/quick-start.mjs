import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { resolveBrowserExecutable } from "../packages/core/src/browser/browser-executable.ts";

const started = Date.now();
const root = resolve(import.meta.dirname, "..");
function run(command, ...args) {
  const child = spawnSync(command, args, { cwd: root, stdio: "inherit", env: process.env });
  if (child.error) throw child.error;
  if (child.status !== 0) process.exit(child.status ?? 1);
}
const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
if (!process.argv.includes("--launch-only")) {
  run(pnpm, "run", "agent-device:install");
  run(pnpm, "run", "agent-device:build");
  run(pnpm, "install", "--frozen-lockfile");
}
const browser = resolveBrowserExecutable();
if (!browser.path && !browser.configured) {
  const require = createRequire(resolve(root, "packages/core/package.json"));
  const { chromium } = require("playwright-core");
  const { existsSync } = await import("node:fs");
  if (!existsSync(chromium.executablePath())) {
    run(
      process.execPath,
      resolve(root, "packages/core/node_modules/playwright-core/cli.js"),
      "install",
      "chromium",
      "--no-shell",
    );
  }
  process.env.RELAY_BROWSER_EXECUTABLE = chromium.executablePath();
}
run(pnpm, "run", "doctor", "--web");
if (process.argv.includes("--benchmark")) {
  process.env.RELAY_SETUP_STARTED_MS = String(started);
  console.log("Setup time (ms)", Date.now() - started);
  run(process.execPath, "--import", "tsx", "scripts/recorded-browser-check.mjs", "--first-replay");
} else if (!process.argv.includes("--check"))
  run(pnpm, process.argv.includes("--desktop") ? "dev:desktop" : "dev:web");
