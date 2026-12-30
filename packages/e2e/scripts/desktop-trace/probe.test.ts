// This probe only requests a stream for a non-activating test panel behind the desktop
// in the probe's own process. It never prompts for Screen Recording access.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

test(
  "record only the probe's synthetic window and decode its private silent MP4",
  {
    skip: process.platform !== "darwin" || process.env.RELAY_TRACE_PROBE !== "1",
  },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "relay-window-probe-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const driver = await readFile(
      new URL("../../desktop/accessibility.swift", import.meta.url),
      "utf8",
    );
    const marker = driver.indexOf("// A cancelled worker");
    assert.ok(marker > 0);
    const fixture = await readFile(new URL("./probe.swift", import.meta.url), "utf8");
    const source = join(dir, "probe.swift");
    await writeFile(source, driver.slice(0, marker) + fixture);
    const { stdout } = await promisify(execFile)(
      "/usr/bin/swift",
      [source, join(dir, "test.mp4")],
      {
        timeout: 45_000,
      },
    );
    if (stdout.trim() === "unavailable") {
      t.skip("Requires macOS 14.2 and existing screen recording access.");
      return;
    }
    const result = JSON.parse(stdout);
    assert.ok(result.duration > 0.5);
    assert.ok(result.samples > 0);
    assert.equal(result.audio, 0);
    assert.equal(result.video, 1);
    assert.ok(result.changes > 1);
    t.diagnostic(JSON.stringify(result));
  },
);
