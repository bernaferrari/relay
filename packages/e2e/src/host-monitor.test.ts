import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fleetSnapshotSchema } from "@relay/protocol";
import { readCredentials } from "./host-config.js";
import { hostClient } from "./host-http.js";
import { type HostSnapshot } from "./host-model.js";

test("the temporary Fleet demo serves a real failure, supervises workers and removes private state on stop", async (t) => {
  const tmp = await mkdtemp(join(await realpath(tmpdir()), "relay-monitor-"));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const child = spawn(
    process.execPath,
    [
      "--import",
      import.meta.resolve("tsx"),
      join(import.meta.dirname, "../scripts/host-rehearse.ts"),
      "--tests",
      "20",
      "--machines",
      "2",
      "--fault",
      "--monitor",
    ],
    {
      env: { PATH: process.env.PATH, HOME: tmp, TMPDIR: tmp },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const exited = once(child, "close");
  let stdout = "",
    instructions = "";
  child.stderr.on("data", (bytes) => (instructions += bytes.toString()));
  child.stdout.on("data", (bytes) => (stdout += bytes.toString()));
  async function until(done: () => Promise<boolean> | boolean) {
    const end = Date.now() + 60000;
    while (!(await done())) {
      assert.equal(child.exitCode, null, "The monitored fixture ended too early.");
      assert.ok(Date.now() < end, "The monitored fixture did not reach its expected state.");
      await sleep(80);
    }
  }
  try {
    await until(() => instructions.includes("Open Fleet in Relay."));
    const output = JSON.parse(stdout);
    assert.equal(output.status, "failed");
    assert.equal(output.unclean, 1);
    assert.equal(output.openIncidents, 1);
    const session = join(output.output, "..");
    assert.equal(session.startsWith(tmp + "/relay-host-trial-"), true);
    const path = (name: string) => join(session, "private", name + ".json");
    const viewer = await readCredentials(path("viewer")),
      operator = await readCredentials(path("operator"));
    for (const role of ["viewer", "operator"]) {
      assert.ok(
        instructions.includes("RELAY_FLEET_" + role.toUpperCase() + "='" + path(role) + "'"),
      );
      assert.ok(instructions.includes("RELAY_STATE_DIR='" + join(session, role, "state") + "'"));
    }
    assert.equal(instructions.split("pnpm --filter @relay/desktop preview").length, 3);
    for (const token of [operator.token, viewer.token])
      assert.equal((stdout + instructions).includes(token), false);
    const read = hostClient(viewer),
      manage = hostClient(operator);
    const status = async () => {
      const { access, ...snapshot } = await read<HostSnapshot & { access: string }>({
        action: "status",
      });
      assert.equal(access, "viewer");
      return fleetSnapshotSchema.parse(snapshot);
    };
    await until(async () => (await status()).workers.every((w) => w.online));
    const snapshot = await status();
    assert.equal(snapshot.workers.length, 2);
    assert.equal(snapshot.jobs[0]?.status, "failed");
    assert.equal(snapshot.incidents?.[0]?.state, "open");
    const worker = "mac-1";
    await assert.rejects(read({ action: "drain", worker }), { status: 403 });
    await manage({ action: "drain", worker });
    await until(async () =>
      (await status()).workers.some((w) => w.id === worker && w.draining && !w.online),
    );
    await manage({ action: "enable", worker });
    await until(async () => (await status()).workers.every((w) => w.online && !w.draining));
    assert.equal((await status()).jobs.length, 1);
  } finally {
    child.kill("SIGTERM");
    const fallback = setTimeout(() => child.kill("SIGKILL"), 12000);
    try {
      await exited;
    } finally {
      clearTimeout(fallback);
    }
  }
  assert.equal(child.exitCode, 1, "Expected the original failing verdict on orderly shutdown.");
  assert.deepEqual(
    (await readdir(tmp)).filter((name) => name.startsWith("relay-host-")),
    [],
  );
});
