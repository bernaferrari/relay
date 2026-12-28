/** Exercise the real Fleet route, Relay API, coordinator and workers without a device or account. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const root = join(import.meta.dirname, "..");

export async function rehearsal(tmp, cleanup, web = false) {
  const child = spawn(
    process.execPath,
    [
      "--import",
      import.meta.resolve("tsx"),
      "packages/e2e/scripts/host-rehearse.ts",
      "--tests",
      "20",
      "--machines",
      "2",
      "--fault",
      web ? "--web" : "--monitor",
    ],
    {
      cwd: root,
      env: { PATH: process.env.PATH, HOME: tmp, TMPDIR: tmp },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const exited = once(child, "close");
  async function stop() {
    if (child.exitCode === null && !child.signalCode) child.kill("SIGTERM");
    const fallback = setTimeout(() => child.kill("SIGKILL"), 15000);
    try {
      await exited;
    } finally {
      clearTimeout(fallback);
    }
  }
  cleanup.defer(stop);
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (bytes) => (stdout += bytes.toString()));
  child.stderr.on("data", (bytes) => (stderr += bytes.toString()));
  const deadline = Date.now() + 180000;
  const website = /Relay Fleet · (http:\/\/127\.0\.0\.1:\d+)\s/u;
  while (
    !stdout.includes("\n") ||
    !(web ? website.test(stderr) : stderr.includes("Open Fleet in Relay."))
  ) {
    assert.ok(
      child.exitCode === null && !child.signalCode && Date.now() < deadline,
      "Fleet rehearsal failed to start. " + stderr.slice(-1200),
    );
    await sleep(100);
  }
  const report = JSON.parse(stdout);
  assert.equal(report.completed, 20);
  assert.equal(report.workersUsed, 2);
  assert.equal(report.openIncidents, 1);
  assert.equal(report.status, "failed");
  const session = dirname(report.output);
  assert.equal(dirname(session), tmp);
  return {
    url: website.exec(stderr)?.[1],
    operator: join(session, "private/operator.json"),
    viewer: join(session, "private/viewer.json"),
    async shutdown() {
      await stop();
      assert.equal(child.exitCode, 1, "The deliberate failure must survive orderly shutdown.");
      assert.ok(!(await readdir(tmp)).some((name) => name.startsWith("relay-host-trial-")));
    },
  };
}
