import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";
import { changeFilter, gitChanges, planChanges } from "./change-plan.js";

const tests = [
  { id: "a", file: "a.e2e.ts" },
  { id: "a-alt", file: "a.e2e.ts" },
  { id: "b", file: "b.e2e.ts" },
];

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "relay-changes-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = join(root, "qa");
  await mkdir(project);
  const config = join(project, "e2e.config.ts");
  await writeFile(config, 'import "./shared.ts";');
  await writeFile(join(project, "shared.ts"), "export const base=2;");
  await writeFile(join(project, "a.e2e.ts"), 'import "./bridge.js"; import "./shared.ts";');
  await writeFile(join(project, "b.e2e.ts"), 'import {test} from "e2e";');
  await writeFile(join(project, "bridge.ts"), 'export {data} from "../data.ts";');
  await writeFile(join(root, "data.ts"), 'import "./qa/bridge.ts"; export const data=1;');
  const signal = AbortSignal.timeout(30000);
  const changes = (files: string[]) => ({ root, base: "abc", files });
  const select = (...files: string[]) =>
    planChanges(tests, project, config, changes(files), signal);
  return { root, project, config, select, signal, changes };
}

test("retains every variant of a changed test or transitive dependency, including reexports and cycles", async (t) => {
  const { select } = await fixture(t);
  for (const file of ["qa/a.e2e.ts", "qa/bridge.ts", "data.ts"]) {
    const plan = await select(file);
    assert.equal(plan.scope, "affected", plan.reason);
    assert.deepEqual(
      plan.selected.map((item) => item.id),
      ["a", "a-alt"],
    );
    assert.deepEqual(plan.selected[0].via, [file]);
  }
  assert.equal((await select("qa/b.e2e.ts")).omitted, 2);
});

test("never narrows a mixed, missing, malformed, ambiguous or computed dependency graph", async (t) => {
  const { root, project, select } = await fixture(t);
  for (const paths of [
    [],
    ["qa/shared.ts"],
    ["qa/e2e.config.ts"],
    ["data.ts", "new.ts"],
    ["../data.ts"],
  ])
    assert.equal((await select(...paths)).scope, "full");
  const b = join(project, "b.e2e.ts");
  for (const code of [
    "import(name);",
    'require("./shared.ts");',
    'import "unknown-alias";',
    'import "./missing";',
    "export const =;",
  ]) {
    await writeFile(b, code);
    assert.equal((await select("data.ts")).scope, "full", code);
  }
  await writeFile(b, 'import "./link.ts";');
  await symlink(join(root, "data.ts"), join(project, "link.ts"));
  assert.equal((await select("data.ts")).scope, "full");
  await writeFile(b, "");
  await writeFile(join(project, "bridge.js"), "");
  assert.equal((await select("data.ts")).scope, "full");
});

test("the native e2e filter excludes only independent tests and respects session setup", async (t) => {
  const { project, changes, signal } = await fixture(t);
  const context = {
    projectRoot: project,
    changes: changes(["data.ts"]),
    configFile: "qa/e2e.config.ts",
    signal,
    log: () => {},
    redact: (s: string) => s,
  };
  const rows = tests.map((item) => ({ ...item, tags: [], titlePath: [item.id] }));
  const result = await changeFilter.filter(rows, context);
  assert.deepEqual(Object.keys(result.exclude), ["b"]);
  const configured = await changeFilter.filter(
    rows.map((item) => ({ ...item, setupFile: "setup.ts" })),
    context,
  );
  assert.deepEqual(configured.exclude, {});
});

test("Git includes staged, unstaged and untracked paths relative to the worktree root", async (t) => {
  const { root, project, signal, config } = await fixture(t);
  const git = (...args: string[]) =>
    promisify(execFile)("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd: root });
  await git("init", "-q");
  await git("add", ".");
  await git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.test",
    "commit",
    "--no-gpg-sign",
    "-qm",
    "fixture",
  );
  await writeFile(join(root, "data.ts"), "export const data=2;");
  await git("add", "data.ts");
  await writeFile(join(project, "a.e2e.ts"), "");
  await writeFile(join(project, "a file.ts"), "");
  assert.deepEqual((await gitChanges(project, "HEAD", signal))?.files, [
    "data.ts",
    "qa/a file.ts",
    "qa/a.e2e.ts",
  ]);
  for (const ref of ["--help", "absent-branch"]) {
    const plan = await planChanges(
      tests,
      project,
      config,
      await gitChanges(project, ref, signal),
      signal,
    );
    assert.equal(plan.scope, "full");
    assert.equal(plan.omitted, 0);
  }
});
