import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";
import { fingerprint, runnerVersion, treeDigest } from "./fleet-plan.js";
import { preflight } from "./preflight.js";

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "private-worker-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const project = join(dir, "private-project");
  const artifact = join(dir, "private-build.app");
  const pool = join(dir, "pool");
  const run = join(pool, "last");
  const marker = join(dir, "unexpected");
  const source = `import {writeFileSync} from "node:fs";
  writeFileSync(${JSON.stringify(marker)},"private-content");
  throw Error("private-content");`;
  await mkdir(join(project, "tests"), { recursive: true });
  await symlink(join(import.meta.dirname, "../node_modules"), join(project, "node_modules"), "dir");
  const { devDependencies } = JSON.parse(
    await readFile(join(import.meta.dirname, "../package.json"), "utf8"),
  );
  const browser = JSON.parse(
    await readFile(join(project, "node_modules/playwright-core/package.json"), "utf8"),
  );
  await writeFile(
    join(project, "package.json"),
    JSON.stringify({
      type: "module",
      devDependencies: {
        e2e: runnerVersion,
        "@e2e-dev/desktop": devDependencies["@e2e-dev/desktop"],
        "playwright-core": browser.version,
      },
    }),
  );
  await writeFile(
    join(project, "e2e.config.ts"),
    source + "\n// @e2e-dev/desktop RELAY_FLEET_ARTIFACT",
  );
  await writeFile(join(project, "tests/case.e2e.ts"), source);
  await mkdir(join(artifact, "Contents/MacOS"), { recursive: true });
  await writeFile(
    join(artifact, "Contents/Info.plist"),
    '<plist version="1.0"><dict><key>CFBundleExecutable</key><string>Fixture</string></dict></plist>',
  );
  await writeFile(
    join(artifact, "Contents/MacOS/Fixture"),
    "#!/bin/sh\ntouch " + JSON.stringify(marker),
    { mode: 0o700 },
  );
  await mkdir(run, { recursive: true });
  const plan = {
    version: 1,
    runner: runnerVersion,
    target: "macOS",
    projectDigest: await treeDigest(project, true),
    artifactDigest: await treeDigest(artifact),
    inventoryDigest: fingerprint([]),
    machines: 1,
    createdAt: 1,
    deadline: 60000,
    shards: [{ index: 1, ids: ["private-test-id"], estimateMs: 100 }],
  };
  await writeFile(join(run, "plan.json"), JSON.stringify({ plan, digest: fingerprint(plan) }));
  return { project, artifact, pool, run, marker, plan };
}

test("preflight matches a plan without executing config, tests or app and removes only its probe", async (t) => {
  const { project, artifact, pool, run, marker, plan } = await fixture(t);
  const result = await preflight({ project, artifact, run, probePool: pool });
  for (const id of ["driver", "runner", "project", "artifact", "browser", "plan", "pool"]) {
    assert.equal(result.checks.find((c) => c.id === id)?.passed, true, id);
  }
  assert.equal(result.discovery, "not-run");
  assert.equal(result.projectDigest, plan.projectDigest);
  assert.equal(result.artifactDigest, plan.artifactDigest);
  assert.doesNotMatch(JSON.stringify(result), /private-|\.app|\/Users\//);
  assert.deepEqual(await readdir(pool), ["last"]);
  await assert.rejects(readFile(marker), { code: "ENOENT" });
});

test("a second Mac with a different app or project is blocked and no input tree can be probed", async (t) => {
  const { project, artifact, run } = await fixture(t);
  await writeFile(join(artifact, "extra"), "private-build");
  const changed = await preflight({ project, artifact, run, probePool: join(project, "tests") });
  assert.equal(changed.status, "blocked");
  assert.equal(changed.checks.find((c) => c.id === "plan")?.passed, false);
  assert.equal(changed.checks.find((c) => c.id === "pool")?.passed, false);
  await rm(join(artifact, "extra"));
  await writeFile(join(project, "package.json"), '{"devDependencies":{"e2e":"99"}}');
  const projectChange = await preflight({ project, artifact, run });
  for (const id of ["runner", "driver", "plan"]) {
    assert.equal(projectChange.checks.find((c) => c.id === id)?.passed, false, id);
  }
  assert.equal(
    projectChange.checks.some((c) => c.id === "pool"),
    false,
  );
});

test("incomplete embedded drivers, unsafe session permissions and invalid plans block without leaking details", async (t) => {
  const { project, artifact, pool, run } = await fixture(t);
  await writeFile(join(run, "plan.json"), "{private-plandata");
  await writeFile(join(project, "e2e.config.ts"), "// ./driver/engine.ts RELAY_FLEET_ARTIFACT");
  await writeFile(join(project, "tests/case.e2e.ts"), "// approveDesktopSignIn");
  await chmod(pool, 0o700);
  await writeFile(join(pool, "session.json"), "private-cookie");
  await chmod(join(pool, "session.json"), 0o644);
  const cli = join(import.meta.dirname, "../scripts/preflight.ts");
  const call = async (args: string[]) =>
    promisify(execFile)(process.execPath, ["--import", "tsx", cli, ...args], {
      env: { ...process.env, RELAY_BROWSER_HOME: pool },
    });
  await assert.rejects(
    call(["--json", "--project", project, "--artifact", artifact, "--run", run]),
    (error: { code: number; stdout: string; stderr: string }) => {
      assert.equal(error.code, 1);
      const { checks } = JSON.parse(error.stdout);
      for (const id of ["plan", "driver", "browser", "credentials"]) {
        assert.equal(checks.find((c: { id: string }) => c.id === id)?.passed, false, id);
      }
      assert.doesNotMatch(error.stdout + error.stderr, /private-/);
      return true;
    },
  );
  await assert.rejects(call(["--project", project, "--trust-project"]), { code: 3 });
});

test("in-tree examples resolve workspace pins and the shared Swift engine without running it", async (t) => {
  const { artifact } = await fixture(t);
  const project = await mkdtemp(join(import.meta.dirname, "../examples/.preflight-"));
  t.after(() => rm(project, { recursive: true, force: true }));
  await mkdir(join(project, "tests"));
  const sentinel = 'throw Error("Preflight must never execute project code.");';
  await writeFile(
    join(project, "e2e.config.ts"),
    'import { embeddedDesktop } from "../../desktop/engine.ts";\n' +
      "const artifact = process.env.RELAY_FLEET_ARTIFACT;\n" +
      sentinel,
  );
  await writeFile(join(project, "tests/local.e2e.ts"), sentinel);
  const result = await preflight({ project, artifact });
  for (const id of ["project", "runner", "driver", "browser"]) {
    assert.equal(result.checks.find((c) => c.id === id)?.passed, true, id);
  }
  assert.equal(result.discovery, "not-run");
});
