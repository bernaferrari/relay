import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { createRequire } from "node:module";
import { electron } from "@e2e-dev/electron";
import { defineConfig, defineService } from "e2e";

const desktop = resolve("../../../desktop");
const requireDesktop = createRequire(join(desktop, "package.json"));

const relay = defineService({
  async *start({ signal }) {
    const dir = await mkdtemp(join(tmpdir(), "relay-desktop-test-"));
    const child = spawn(
      process.execPath,
      process.env.RELAY_LIVE_RECORDER === "1"
        ? ["packages/desktop/out/server/index.cjs", "--port", "0"]
        : ["--import", "tsx", "packages/server/src/index.ts", "--port", "0"],
      {
        cwd: resolve("../../../.."),
        env: {
          ...process.env,
          RELAY_AUTH_TOKEN: "",
          RELAY_STATE_DIR: join(dir, "state"),
          RELAY_RUNS_DIR: join(dir, "runs"),
          RELAY_SKIP_BROWSER_WARMUP: "1",
          RELAY_SKIP_MAP_BACKFILL: "1",
        },
        stdio: ["ignore", "pipe", "inherit"],
        signal,
      },
    );
    const closed = once(child, "close");
    try {
      const lines = createInterface({ input: child.stdout });
      for await (const line of lines) {
        const match = /^@relay\/server listening on (http:\/\/127\.0\.0\.1:\d+)$/.exec(line);
        if (match) {
          yield { url: match[1] };
          return;
        }
      }
      throw new Error("Relay exited before reporting its test port.");
    } finally {
      child.kill();
      await closed;
      await rm(dir, { recursive: true, force: true });
    }
  },
});

export default defineConfig({
  services: { relay },
  ...(process.env.RELAY_LIVE_RECORDER === "1"
    ? { tests: "recorder/*.e2e.ts", timeout: 180_000 }
    : {}),
  ...(process.env.RELAY_LIVE_CHAT === "1" ? { tests: "live/*.e2e.ts", timeout: 480_000 } : {}),
  targets: [
    {
      name: "relay",
      engine: electron({ executablePath: requireDesktop("electron") }),
      app: { appPath: desktop },
    },
  ],
  workers: 1,
  retries: 0,
  cache: "off",
  output: ".relay/upstream",
  assertionTimeout: 15000,
});
