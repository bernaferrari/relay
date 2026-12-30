import assert from "node:assert/strict";
import { access, chmod, link, lstat, rename, symlink, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { source, withDesktopHelper } from "./build.js";
import { desktopCommand } from "../../desktop/helper-lease.js";
import { startup } from "./timing.js";

test("disabled batches preserve the interpreter and reject path injection", async () => {
  await withDesktopHelper(false, new AbortController().signal, async ({ lease, setupMs }) => {
    assert.equal(lease, undefined);
    assert.equal(setupMs, 0);
    assert.deepEqual(desktopCommand(source, lease), { program: "/usr/bin/swift", args: [source] });
  });
  for (const unknown of ["", "/tmp/helper", "../helper", "x".repeat(300)]) {
    assert.throws(() => desktopCommand(source, unknown), /Invalid desktop helper lease/);
  }
});
test("an already cancelled batch cannot compile or execute", async () => {
  await assert.rejects(
    withDesktopHelper(true, AbortSignal.abort(), async () => assert.fail()),
    { name: "AbortError" },
  );
});

test(
  "compile once, reject changed binary or source, clean on callback failure",
  {
    skip: process.platform !== "darwin" || process.env.RELAY_HELPER_PROBE !== "1",
  },
  async () => {
    let folder: string | undefined;
    const stop = new AbortController();
    const sentinel = new Error("Stopping fixture.");
    await assert.rejects(
      withDesktopHelper(true, stop.signal, async ({ lease }) => {
        assert.ok(lease);
        const { program, args } = desktopCommand(source, lease);
        folder = dirname(program);
        assert.equal(args.length, 0);
        assert.equal((await lstat(folder)).mode & 0o777, 0o700);
        assert.equal((await lstat(program)).mode & 0o777, 0o500);
        assert.ok((await startup(lease)) >= 0);
        assert.equal(desktopCommand(source, lease).program, program);
        const other = join(folder, "different.swift");
        await writeFile(other, "// not the reviewed source");
        assert.throws(() => desktopCommand(other, lease), /changed/);
        const hardlink = join(folder, "copy");
        await link(program, hardlink);
        assert.throws(() => desktopCommand(source, lease), /permissions/);
        await unlink(hardlink);
        await chmod(folder, 0o755);
        assert.throws(() => desktopCommand(source, lease), /unsafe/);
        await chmod(folder, 0o700);
        await rename(program, hardlink);
        await symlink(hardlink, program);
        assert.throws(() => desktopCommand(source, lease));
        await unlink(program);
        await rename(hardlink, program);
        const fakeDigest = lease.slice(0, -1) + (lease.endsWith("1") ? "2" : "1");
        assert.throws(() => desktopCommand(source, fakeDigest), /changed/);
        throw sentinel;
      }),
      (error) => error === sentinel,
    );
    assert.ok(folder);
    await assert.rejects(access(folder), { code: "ENOENT" });
  },
);
