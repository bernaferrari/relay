import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { checkFleetSpace, minimumFreeMiB } from "./fleet-space.js";
import { reportFleet } from "./fleet-report.js";

const impossible = "99999999999999999999";

test("workers accept exact MiB limits and conceal unavailable volume paths", async (t) => {
  assert.equal(minimumFreeMiB(undefined), undefined);
  assert.equal(minimumFreeMiB(impossible), 99999999999999999999n);
  for (const value of ["", "0", "-5", "1e3", "0.5", "1GiB", " 8", impossible + "1"])
    assert.throws(() => minimumFreeMiB(value), /RELAY_FLEET_MIN_FREE_MIB/);
  const root = await mkdtemp(join(tmpdir(), "relay-space-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const missing = join(root, "private-volume");
  await assert.rejects(checkFleetSpace(root, missing, 1n), {
    message: "Cannot verify free space for run receipts. Check the volume and permissions.",
  });
  await symlink(root, join(root, ".relay"), "dir");
  await assert.rejects(checkFleetSpace(root, root, 1n), {
    message: "Cannot verify free space for project evidence. Check the volume and permissions.",
  });
});

test("disk pressure stops new claims, preserves earlier receipts and leaves portable slots untouched", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "relay-space-worker-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = join(root, "project"),
    artifact = join(root, "Example.app"),
    run = join(root, "run"),
    marker = join(root, "invocations");
  await mkdir(join(artifact, "Contents"), { recursive: true });
  await writeFile(join(artifact, "Contents/Info.plist"), "fixture");
  await mkdir(join(project, "tests"), { recursive: true });
  await symlink(join(import.meta.dirname, "../node_modules"), join(project, "node_modules"), "dir");
  await writeFile(join(project, "package.json"), '{"type":"module"}');
  await writeFile(
    join(project, "e2e.config.ts"),
    'export default {targets:[{name:"macOS",platform:"macos"}]}',
  );
  await writeFile(
    join(project, "tests", "offline.e2e.ts"),
    `
    import {test} from "e2e";
    import {appendFileSync} from "node:fs";
    for(let i=0;i<2;i++) test("case "+i,async()=>{appendFileSync(${JSON.stringify(marker)},String(i))});
  `,
  );
  // Simulate a quota hit after the first action in this subprocess. There is
  // no need to fill a real disk or mock the upstream test runner.
  const probe = join(root, "quota.mjs");
  await writeFile(
    probe,
    `
    import fs from "node:fs/promises";
    import {existsSync} from "node:fs";
    import {basename} from "node:path";
    import {syncBuiltinESMExports} from "node:module";
    const native=fs.statfs;
    fs.statfs=async(path, options)=>{
      if(!process.env.RELAY_FLEET_MIN_FREE_MIB)throw Error("Disabled worker read disk space");
      if(basename(path)==="run" && existsSync(${JSON.stringify(marker)}))
        return {frsize:1024n,bsize:8192n,bavail:1023n,bfree:100000n,blocks:200000n};
      return native(path,options);
    };
    syncBuiltinESMExports();
  `,
  );
  const cli = async (
    command: string,
    output: string,
    limit: string | undefined,
    ...args: string[]
  ) => {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [
        "--import",
        "tsx",
        "--import",
        probe,
        join(import.meta.dirname, "../scripts/fleet.ts"),
        command,
        "--run",
        output,
        "--project",
        project,
        "--artifact",
        artifact,
        "--target",
        "macOS",
        "--trust-project",
        ...args,
      ],
      { env: { ...process.env, HOME: root, RELAY_FLEET_MIN_FREE_MIB: limit }, timeout: 60000 },
    );
    return JSON.parse(stdout);
  };
  await cli("plan", run, undefined, "--batch", "1");
  await assert.rejects(
    cli("work", run, impossible),
    (error: Error & { code: number; stderr: string }) => {
      assert.equal(error.code, 3);
      assert.match(error.stderr, /Insufficient free space for project evidence/);
      assert.doesNotMatch(error.stderr, /relay-space-worker/);
      return true;
    },
  );
  assert.deepEqual(await readdir(run), ["plan.json"]);
  await assert.rejects(readFile(marker), { code: "ENOENT" });
  await assert.rejects(
    cli("work", run, "1"),
    /Insufficient free space for run receipts. 0 MiB available/,
  );
  const partial = await reportFleet(run);
  assert.equal(partial.counts.passed, 1);
  assert.equal(partial.counts.pending, 1);
  assert.equal(partial.counts.unfinished, 0);
  assert.equal((await readFile(marker, "utf8")).length, 1);
  assert.equal((await cli("work", run, undefined)).completed, 1);
  assert.equal((await reportFleet(run)).status, "passed");
  assert.match(await readFile(marker, "utf8"), /^(01|10)$/);
  const plan = join(root, "portable"),
    job = join(root, "job");
  const { digest } = await cli("plan", plan, undefined, "--portable");
  const delivery = ["--plan", plan, "--digest", digest, "--slot", "1"];
  await assert.rejects(cli("work", job, impossible, ...delivery), /Insufficient free space/);
  await assert.rejects(readdir(job), { code: "ENOENT" });
  await assert.rejects(readdir(join(root, ".relay", "portable-claims")), { code: "ENOENT" });
  assert.equal((await cli("work", job, "1", ...delivery)).completed, 1);
  assert.equal((await reportFleet(job)).status, "passed");
});
