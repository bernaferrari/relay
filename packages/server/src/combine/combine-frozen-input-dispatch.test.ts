import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { fixtureStore } from "./combine-frozen-input-store.js";

const run = promisify(execFile);
const fixture = fileURLToPath(new URL("./combine-frozen-input-fixture.ts", import.meta.url));
const loader = fileURLToPath(new URL("./combine-frozen-input-sdk-loader.mjs", import.meta.url));

test(
  "public Plan dispatch and fresh-process resume consume immutable prompt rows, while a new Plan run uses explicitly updated rows",
  { timeout: 130_000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "relay-frozen-input-dispatch-"));
    const environment = {
      ...process.env,
      // The child uses an absolute Node path. Platform tools are deliberately
      // absent even if an unexpected collector escapes the SDK test transport.
      PATH: "",
      ...fixtureStore(join(root, "admitted")),
      AGENT_DEVICE_SESSION: "frozen-input-fixture",
      RELAY_SKIP_BROWSER_WARMUP: "1",
      RELAY_AUTO_VISUAL_EVIDENCE: "0",
      RELAY_AUTO_STATE_DELAY_MS: "0",
    };
    const phase = async (name: "admit" | "resume") => {
      const result = await run(
        process.execPath,
        ["--import", "tsx", "--import", loader, fixture, name],
        {
          env: environment,
          timeout: 60_000,
          signal: t.signal,
          killSignal: "SIGKILL",
          maxBuffer: 1024 * 1024,
        },
      );
      const line = result.stdout.split("\n").find((item) => item.startsWith("FIXTURE_RESULT "));
      assert.ok(
        line,
        `${name} did not return its proof receipt: ${result.stdout}\n${result.stderr}`,
      );
      return JSON.parse(line.slice("FIXTURE_RESULT ".length)) as {
        pid: number;
        typed: string[];
        pending: number;
        rejected: string[];
      };
    };
    try {
      const admitted = await phase("admit");
      assert.deepEqual(admitted.typed, ["  First prompt\nwith preserved spacing.\n"]);
      assert.equal(admitted.pending, 1);
      const resumed = await phase("resume");
      assert.notEqual(admitted.pid, resumed.pid, "resume must reload state in a new process");
      assert.deepEqual(resumed.typed, [
        "Second prompt — a different public value",
        "New first prompt",
        "New second prompt",
      ]);
      assert.deepEqual(resumed.rejected, [
        "authored",
        "gap",
        "profile",
        "cas",
        "timestamp",
        "retired-row",
        "unknown-cell",
        "missing-input",
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
