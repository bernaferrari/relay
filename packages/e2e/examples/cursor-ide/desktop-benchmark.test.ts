import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import type { Report, Screen } from "e2e";
import {
  canContinue,
  measure,
  parseBenchmark,
  summarize,
} from "../../scripts/desktop-benchmark.ts";
import { pinnedRunnerVersion } from "../../src/runner-version.ts";
import { journeys, routes } from "./navigation.ts";
import { cursorUI } from "./ui.ts";

test("benchmark requires an explicit repeatable journey and never promotes a background selection", () => {
  const args = ["--repeat", "100", "--out", "new", "--case"];
  assert.equal(parseBenchmark([...args, "saved"]).mode, "background");
  assert.equal(parseBenchmark([...args, "composer"]).repeat, 100);
  for (const key of ["send", "create", "workspace", "constructor", "saved|compose", "__proto__"])
    assert.throws(() => parseBenchmark([...args, key]));
  for (const key of ["send", "create"])
    assert.throws(() => parseBenchmark([...args, key, "--mode", "foreground"]));
  assert.equal(parseBenchmark([...args, "workspace", "--mode", "foreground"]).key, "workspace");
  for (const repeat of ["0", "1.5", "1e2", "1001"])
    assert.throws(() => parseBenchmark(["--repeat", repeat, ...args.slice(2), "saved"]));
  assert.throws(() => parseBenchmark([...args, "saved", "--case", "composer"]));
  for (const out of ["/tmp/new", "../new", "a/b", ".", ".."])
    assert.throws(() => parseBenchmark(["--repeat", "1", "--case", "saved", "--out", out]));
});

test("a dialog or existing draft blocks navigation before input without exposing the draft", async () => {
  for (const blocked of [true, false]) {
    let actions = 0;
    const locator = {
      or() {
        return this;
      },
      first() {
        return this;
      },
      filter() {
        return this;
      },
      async isVisible() {
        return blocked;
      },
      async tap() {
        actions++;
      },
    };
    const prompt = {
      ...locator,
      async isVisible() {
        return true;
      },
      async inputValue() {
        return "private draft";
      },
    };
    const ui = cursorUI({
      getByRole: (_: string, name: unknown) => (name === "Prompt" ? prompt : locator),
      getByText: () => locator,
    } as unknown as Screen);
    await assert.rejects(
      ui.openChat(),
      (err: Error) =>
        err.message.startsWith("Unsafe starting state") && !err.message.includes("private"),
    );
    assert.equal(actions, 0);
  }
});

test("a stability claim needs 100 completed comparable results and uses successful durations only", () => {
  const environment = { platform: "macOS", build: "3.1", initialState: "a" };
  const clean = Array.from({ length: 99 }, (_, i) => ({
    status: "passed" as const,
    durationMs: i + 1,
    environment,
  }));
  assert.equal(summarize(clean, 100).assessment, "insufficient-evidence");
  const result = summarize([...clean, { status: "failed", durationMs: 1, environment }], 100);
  assert.equal(result.assessment, "met");
  assert.equal(result.firstPassRate, 0.99);
  assert.equal(result.p50Ms, 50);
  assert.equal(result.p95Ms, 95);
  assert.equal(
    summarize([...clean, { status: "blocked", environment }], 100).assessment,
    "insufficient-evidence",
  );
  for (const changed of [{ build: "3.2" }, { platform: "macOS 27" }, { initialState: "b" }]) {
    assert.equal(
      summarize([...clean, { status: "passed", environment: { ...environment, ...changed } }], 100)
        .comparable,
      false,
    );
  }
});

test("benchmark rejects retries, skipped steps, extra selections and incomplete cleanup", () => {
  function report() {
    return {
      runner: { name: "e2e", version: pinnedRunnerVersion },
      results: [
        {
          id: "one",
          platform: "macos",
          targetId: "cursor",
          file: "tests/background.e2e.ts",
          kind: "test",
          selected: true,
          repeat: 0,
          titlePath: [journeys.saved.title],
          status: "passed",
          attempts: [
            {
              index: 0,
              status: "passed",
              durationMs: 200,
              cleanup: "complete",
              secondaryErrors: [],
              steps: journeys.saved.steps.map((k) => ({
                api: "test.step",
                label: routes[k].action,
                status: "passed",
                durationMs: 20,
              })),
            },
          ],
        },
      ],
      status: "passed",
      exitCode: 0,
      errors: [],
    } as unknown as Report["run"];
  }
  assert.equal(measure("saved", "one", report(), 0).status, "passed");
  assert.equal(measure("saved", "one", report(), 1).status, "blocked");
  const locked = report();
  Object.assign(locked, { status: "error", exitCode: 2 });
  Object.assign(locked.results[0].attempts[0], {
    status: "failed",
    steps: [],
    error: {
      code: "ENGINE_FAILURE",
      message: "Unlock this Mac and return to the runner’s desktop session before replay.",
    },
  });
  const sample = measure("saved", "one", locked, 2);
  assert.equal(sample.status, "blocked");
  assert.match(sample.reason!, /Mac locked/);
  assert.equal(canContinue("saved", sample), false);
  assert.equal(summarize([sample], 100).remaining, 99);
  const changes: ((run: Report["run"]) => void)[] = [
    (r) => Object.assign(r, { results: [...r.results, r.results[0]] }),
    (r) =>
      Object.assign(r.results[0], {
        attempts: [...r.results[0].attempts, r.results[0].attempts[0]],
      }),
    (r) => Object.assign(r.results[0].attempts[0], { steps: [] }),
    (r) => Object.assign(r.results[0].attempts[0], { cleanup: "incomplete" }),
  ];
  for (const change of changes) {
    const run = report();
    change(run);
    assert.equal(measure("saved", "one", run, 0).status, "blocked");
  }
});

test("the CLI uses the pinned runner with separate private evidence and no live app", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "desktop-benchmark-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const pkg = resolve(import.meta.dirname, "../..");
  const project = join(dir, "examples/cursor-ide");
  const script = join(dir, "scripts/desktop-benchmark.ts");
  const out = join(project, ".relay/benchmarks/out");
  await mkdir(join(project, "tests"), { recursive: true });
  await mkdir(join(project, ".relay"));
  await mkdir(join(dir, "scripts"));
  await mkdir(join(dir, "desktop"));
  await mkdir(join(dir, "examples/cursor-message"));
  await writeFile(join(dir, "package.json"), '{"type":"module"}');
  for (const name of ["src", "node_modules"])
    await symlink(join(pkg, name), join(dir, name), "dir");
  await mkdir(join(dir, "scripts/desktop-helper"));
  for (const name of [
    "scripts/desktop-benchmark.ts",
    "scripts/desktop-helper/build.ts",
    "desktop/helper-lease.ts",
  ])
    await copyFile(join(pkg, name), join(dir, name));
  for (const file of ["navigation.ts", "relay.map.json"])
    await copyFile(join(import.meta.dirname, file), join(project, file));
  await writeFile(join(project, ".relay/review"), "00000001");
  // The empty engine has no desktop, network, or input methods. Its startup
  // creates a metadata-only sidecar in the runner's actual artifact directory.
  await writeFile(
    join(project, "e2e.config.ts"),
    `
    import {defineEngine} from "e2e/engine";
    import {join} from "node:path";
    import {writeFile} from "node:fs/promises";
    const engine=defineEngine({name:"fixture",platform:"macos",spiVersion:1,version:"1.0.0",
      async startAttempt({artifactsDir}){
        if(process.env.RELAY_E2E_BACKGROUND!=="1" || process.env.RELAY_IDE_CAPTURE!=="0" || process.env.RELAY_E2E_TRACE)
          throw Error("Unexpected launch settings");
        await writeFile(join(artifactsDir,"desktop-trace.json"),JSON.stringify({
          version:1,mode:"metadata",platform:"macOS 27.0.0 arm64",build:"3.4 (49)",states:[{id:"0123456789abcdef"}]
        }));
      }
    });
    export default {targets:[{name:"cursor",engine,app:{bundleId:"fixture.only"}}],workers:1,retries:0,cache:"off"};
  `,
  );
  await writeFile(
    join(project, "tests/background.e2e.ts"),
    `
    import {test} from "@e2e-dev/desktop";
    import {journeys,routes} from "../navigation.ts";
    test(journeys.saved.title,async()=>{
      for(const key of journeys.saved.steps) await test.step(routes[key].action,async()=>{});
    });
    test(journeys.composer.title,async()=>{throw Error("Unselected case ran");});
  `,
  );
  const args = ["--import", "tsx", script, "--case", "saved", "--out", "out", "--repeat", "2"];
  const execute = () =>
    promisify(execFile)(process.execPath, args, {
      cwd: dir,
      timeout: 90000,
      env: { ...process.env, RELAY_E2E_TRACE: "1", RELAY_IDE_CAPTURE: "1" },
    });
  try {
    await execute();
  } catch (error) {
    const summary = await readFile(join(out, "summary.json"), "utf8").catch(() => "");
    assert.fail(String(error) + " " + summary);
  }
  const report = JSON.parse(await readFile(join(out, "summary.json"), "utf8"));
  assert.equal(report.summary.passed, 2);
  assert.equal(report.summary.comparable, true);
  assert.equal(report.samples[0].environment.build, "3.4 (49)");
  assert.notEqual(report.samples[0].reportDigest, report.samples[1].reportDigest);
  await assert.rejects(execute(), /EEXIST/);
});
