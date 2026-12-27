import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { promisify } from "node:util";
import { test as base } from "@e2e-dev/electron";
import { expect } from "e2e";
import type config from "../e2e.config.ts";

const test = base.extend<{}, {}, typeof config>({});
const execute = promisify(execFile);

// The renderer and coordinator discover the project separately. Verify that
// what the user downloaded in Relay is what the worker actually enforces.
test("Plan 800 tests in Relay and stop a same-size replacement before dispatch", async ({
  app,
  electron,
  screen,
  services,
}) => {
  const root = await mkdtemp(join(tmpdir(), "relay-ui-plan-"));
  const project = join(root, "Desktop acceptance"),
    artifact = join(root, "Fixture.app");
  const suite = join(root, "suite.json");
  const source = join(project, "tests/coverage.e2e.ts");
  const inventory = (start: number) => `import { test } from "e2e";
    for(let i=${start}; i<${start + 800};i++) test("Desktop flow "+i,async()=>{throw Error("Planning executed a test")});`;
  try {
    await mkdir(join(artifact, "Contents"), { recursive: true });
    await writeFile(join(artifact, "Contents/Info.plist"), "offline fixture");
    await mkdir(join(project, "tests"), { recursive: true });
    await symlink(resolve("../../node_modules"), join(project, "node_modules"), "dir");
    await writeFile(join(project, "package.json"), '{"name":"example","type":"module"}');
    await writeFile(
      join(project, "e2e.config.ts"),
      'export default {targets:[{name:"macOS",platform:"macos"}]}',
    );
    await writeFile(source, inventory(1));
    await electron.launch({ env: { RELAY_URL: services.relay.url } });
    await electron.evaluate(({ BrowserWindow }, path) => {
      const window = BrowserWindow.getAllWindows()[0]!;
      window.setSize(1120, 860);
      window.webContents.session.once("will-download", (_event, item) => item.setSavePath(path));
    }, suite);
    const button = (label: string) => screen.getByRole("button", label, { exact: true });
    await button("Import code tests").tap();
    await screen.getByRole("textbox", "Project folder").fill(project);
    await button("Trust project and open").tap();
    await expect(screen.getByText("800 test cases")).toBeVisible();
    await button("Plan suite").tap();
    await expect(screen.getByText("7m 20s spare")).toBeVisible();
    await expect(screen.getByRole("checkbox", "Require these exact 800 tests")).toBeChecked();
    await app.screenshot("Plan a full desktop suite");
    await button("Download suite.json").tap();
    for (let n = 0; n < 100; n++) {
      if ((await readFile(suite, "utf8").catch(() => "")).trim().endsWith("}")) break;
      await pause(50);
    }
    const settings = JSON.parse(await readFile(suite, "utf8"));
    assert.equal(settings.minimumTests, 800);
    assert.match(settings.selectionDigest, /^[a-f0-9]{64}$/);
    assert.doesNotMatch(JSON.stringify(settings), /Desktop flow|Fixture|Desktop acceptance/);
    // Exercise all identities with just one discovery shard to keep this smoke test fast.
    await writeFile(suite, JSON.stringify({ ...settings, batch: 800 }));
    const plan = (name: string) =>
      execute(
        process.execPath,
        [
          "--import",
          "tsx",
          resolve("../../scripts/fleet.ts"),
          "plan",
          "--suite",
          suite,
          "--project",
          project,
          "--artifact",
          artifact,
          "--trust-project",
          "--run",
          join(root, name),
        ],
        { timeout: 30000, env: { ...process.env, HOME: root } },
      );
    const first = await plan("before");
    assert.equal(JSON.parse(first.stdout).tests, 800);
    await writeFile(source, inventory(2));
    await assert.rejects(plan("after"), /selected tests differ from the reviewed selection/i);
    await assert.rejects(readFile(join(root, "after", "plan.json")), { code: "ENOENT" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
