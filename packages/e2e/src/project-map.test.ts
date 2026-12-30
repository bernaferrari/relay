import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { attachProjectMap, readProjectMap } from "./project-map.js";
import { discoverE2EProject, projectEnvironment, type DiscoveredE2ETest } from "./project.js";
import { runE2EProject } from "./run-project.js";

const edit = { from: "List", action: "Edit", to: "Editor", check: "Editor opens." };
const close = { from: "Editor", action: "Close", to: "List", check: "List visible." };
const journey = { title: "Edit and reopen", steps: ["edit", "close", "edit"] };
const map = { routes: { edit, close }, journeys: { reopen: journey } };

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "relay-project-map-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "relay.map.json");
  async function load(input: unknown) {
    await writeFile(path, JSON.stringify(input));
    return readProjectMap(root);
  }
  return { root, path, load };
}

function pair(id: string, fields: Partial<DiscoveredE2ETest> = {}): DiscoveredE2ETest {
  return {
    id,
    file: "editor.e2e.ts",
    title: journey.title,
    titlePath: ["Catalog", journey.title],
    kind: "test",
    target: "desktop",
    agent: "default",
    disposition: "run",
    ...fields,
  };
}

test("only a declared map can supply steps and only to a uniquely identified test", async (t) => {
  const { root, load } = await fixture(t);
  const supplied = [{ ...edit, key: "invented" }];
  const unmapped = pair("one", { mapSteps: supplied });
  assert.deepEqual(attachProjectMap([unmapped], await readProjectMap(root)), [pair("one")]);
  const paths = await load(map);
  const other = pair("two", { target: "browser" });
  const same = pair("three", { agent: "secondary" });
  const setup = pair("setup", { kind: "setup", mapSteps: supplied });
  const different = pair("four", { title: journey.title + " extra", mapSteps: supplied });
  const mapped = attachProjectMap([unmapped, other, same, setup, different], paths);
  const steps = [
    { ...edit, key: "edit" },
    { ...close, key: "close" },
    { ...edit, key: "edit" },
  ];
  assert.deepEqual(
    mapped.map((test) => test.mapSteps),
    [steps, steps, steps, undefined, undefined],
  );
  for (const variation of [
    { file: "other.e2e.ts" },
    { titlePath: ["Other", journey.title] },
    { id: "duplicate" },
  ]) {
    const items = attachProjectMap([pair("a"), pair("b", variation)], paths);
    assert.ok(items.every((test) => test.mapSteps === undefined));
  }
});

test("the project must declare captures and only runnable unambiguous mapped tests opt in", async (t) => {
  const { load } = await fixture(t);
  const supplied = () => pair("one", { captureSteps: true });
  for (const paths of [undefined, await load(map), await load({ ...map, captureSteps: false })]) {
    assert.equal(attachProjectMap([supplied()], paths)[0].captureSteps, undefined);
  }
  const paths = await load({ ...map, captureSteps: true });
  const cases = [
    supplied(),
    pair("other", { target: "phone" }),
    pair("skipped", { disposition: "skip", target: "browser" }),
    pair("setup", { kind: "setup" }),
    pair("unmapped", { title: "Other", captureSteps: true }),
  ];
  assert.deepEqual(
    attachProjectMap(cases, paths).map((t) => t.captureSteps),
    [true, true, undefined, undefined, undefined],
  );
  assert.ok(attachProjectMap([supplied(), pair("duplicate")], paths).every((t) => !t.captureSteps));
});

test("only the project map can opt a runnable unambiguous test into background runs", async (t) => {
  const { load } = await fixture(t);
  const supplied = () => pair("one", { background: true });
  for (const paths of [undefined, await load(map), await load({ ...map, background: false })]) {
    assert.equal(attachProjectMap([supplied()], paths)[0].background, undefined);
  }
  const paths = await load({ ...map, background: true });
  const tests = attachProjectMap(
    [
      supplied(),
      pair("skipped", { disposition: "skip", target: "secondary" }),
      pair("setup", { kind: "setup" }),
      pair("unmapped", { title: "Other", background: true }),
    ],
    paths,
  );
  assert.deepEqual(
    tests.map((t) => t.background),
    [true, undefined, undefined, undefined],
  );
  assert.equal(tests[0].captureSteps, undefined);
  assert.ok(attachProjectMap([supplied(), pair("duplicate")], paths).every((t) => !t.background));
});

test("individual journey overrides take precedence over the project's background default", async (t) => {
  const { load } = await fixture(t);
  const journeys = {
    active: { ...journey, title: "Foreground", background: false },
    passive: { ...journey, title: "Inactive", background: true },
    inherit: journey,
  };
  for (const background of [undefined, false, true]) {
    const paths = await load({ ...map, journeys, background });
    const tests = attachProjectMap(
      [
        pair("one", { title: "Foreground", background: true }),
        pair("two", { title: "Inactive" }),
        pair("three"),
      ],
      paths,
    );
    assert.deepEqual(
      tests.map((test) => test.background),
      [undefined, true, background || undefined],
    );
  }
  for (const invalid of [
    { background: "1" },
    { background: 1 },
    { background: null },
    { backgroun: true },
  ]) {
    await assert.rejects(
      load({ ...map, journeys: { bad: { ...journey, ...invalid } } }),
      /Invalid relay\.map\.json/,
    );
  }
});

test("background and capture flags apply only to the intended runner process", async (t) => {
  const { root, load } = await fixture(t);
  await symlink(join(import.meta.dirname, "../node_modules"), join(root, "node_modules"), "dir");
  await writeFile(join(root, "package.json"), '{"type":"module"}');
  await writeFile(
    join(root, "e2e.config.ts"),
    'export default {targets:[{name:"api",platform:"api"}],workers:1,cache:"off",retries:0}',
  );
  await mkdir(join(root, "tests"));
  await writeFile(
    join(root, "tests", "env.e2e.ts"),
    `
    import {test} from "e2e";
    import {appendFileSync} from "node:fs";
    test("Edit and reopen",async()=>appendFileSync("calls",
      (process.env.RELAY_E2E_CAPTURE_STEPS??"-")+(process.env.RELAY_E2E_BACKGROUND??"-")+"|"));
  `,
  );
  const environment = {
    ...process.env,
    RELAY_E2E_CAPTURE_STEPS: "1",
    RELAY_E2E_BACKGROUND: "1",
    RELAY_IDE_CAPTURE: "0",
  };
  const ordinary = projectEnvironment(environment);
  assert.ok(!("RELAY_E2E_CAPTURE_STEPS" in ordinary));
  assert.ok(!("RELAY_E2E_BACKGROUND" in ordinary));
  assert.equal(ordinary.RELAY_IDE_CAPTURE, "0");
  const run = (captureSteps?: true, background?: true) =>
    runE2EProject({
      projectRoot: root,
      trust: "trusted-project",
      environment,
      captureSteps,
      background,
      signal: AbortSignal.timeout(30000),
    });
  await assert.rejects(run(true), /support step screenshots/);
  await assert.rejects(run(undefined, true), /support background runs/);
  await load({ ...map, captureSteps: true });
  await assert.rejects(run(undefined, true), /support background runs/);
  await load({ ...map, captureSteps: true, background: true });
  assert.throws(
    () => projectEnvironment(environment, { captureSteps: true, background: true }),
    /cannot capture screenshots/,
  );
  await assert.rejects(run(true, true), /cannot capture screenshots/);
  for (const [capture, background] of [
    [undefined, undefined],
    [true, undefined],
    [undefined, true],
    [undefined, undefined],
  ] as const) {
    assert.equal((await run(capture, background)).exitCode, 0);
  }
  assert.equal(environment.RELAY_E2E_CAPTURE_STEPS, "1");
  assert.equal(environment.RELAY_E2E_BACKGROUND, "1");
  assert.equal(await readFile(join(root, "calls"), "utf8"), "--|1-|-1|--|");
});

test("reject invalid route names, references, discontinuities and ambiguous labels", async (t) => {
  const { load } = await fixture(t);
  for (const malformed of [
    null,
    {},
    { ...map, file: "../another.json" },
    { ...map, captureSteps: "true" },
    { ...map, captureSteps: 1 },
    { ...map, background: "true" },
    { ...map, background: 1 },
    { ...map, background: null },
    { ...map, routes: { "bad key": edit, close } },
    { ...map, routes: { edit: { ...edit, action: "   " }, close } },
    { ...map, routes: { edit: { ...edit, check: "secret\nvalue" }, close } },
    { ...map, routes: { edit: { ...edit, tracking: "unrecognized" }, close } },
    { ...map, routes: { edit, close: { ...close, action: "EDIT" } } },
    {
      ...map,
      journeys: { reopen: journey, duplicate: { ...journey, title: journey.title.toUpperCase() } },
    },
    ...[
      [],
      ["edit", "missing"],
      ["edit", "edit"],
      ["constructor"],
      ["__proto__"],
      [null],
      Array(257).fill("edit"),
    ].map((steps) => ({ ...map, journeys: { test: { ...journey, steps } } })),
  ]) {
    await assert.rejects(load(malformed), /Invalid relay\.map\.json/);
  }
});

test("require a bounded regular file, no symlinks or arbitrary source", async (t) => {
  const { root, path } = await fixture(t);
  const target = join(root, "target.json");
  await writeFile(target, JSON.stringify(map));
  await symlink(target, path);
  await assert.rejects(readProjectMap(root), /symlinks/);
  await rm(path);
  await mkdir(path);
  await assert.rejects(readProjectMap(root), /regular file/);
  await rm(path, { recursive: true });
  await writeFile(path, "module.exports = {}");
  await assert.rejects(readProjectMap(root), /UTF-8 JSON/);
  await writeFile(path, Buffer.alloc(2 * 1024 * 1024 + 1));
  await assert.rejects(readProjectMap(root), /2 MiB/);
});

test("bound expanded declarations and repeated test variants independently", async (t) => {
  const { load } = await fixture(t);
  const repeated = { title: journey.title, steps: Array(256).fill("again") };
  const routes = { again: { ...edit, to: edit.from, check: "a".repeat(1024) } };
  const paths = await load({ routes, journeys: { repeated } });
  const pairs = Array.from({ length: 40 }, (_, index) =>
    pair("test" + index, { target: "target" + index }),
  );
  assert.throws(() => attachProjectMap(pairs, paths), /size limit/);
  const journeys = Object.fromEntries(pairs.map(({ id }) => [id, { ...repeated, title: id }]));
  await assert.rejects(load({ routes, journeys }), /size limit/);
});

test("the pinned runner lists the same test IDs with and without a declarative map", async (t) => {
  const { root, path } = await fixture(t);
  await symlink(join(import.meta.dirname, "../node_modules"), join(root, "node_modules"), "dir");
  await writeFile(join(root, "package.json"), '{"type":"module"}');
  await writeFile(
    join(root, "e2e.config.ts"),
    'export default {targets:[{name:"desktop",platform:"macos"}]}',
  );
  await mkdir(join(root, "tests"));
  await writeFile(
    join(root, "tests", "editor.e2e.ts"),
    'import {test} from "e2e"; test("Edit and reopen",async()=>{throw Error("Discovery must never run this test.")})',
  );
  const list = () => discoverE2EProject(root, "e2e.config.ts", AbortSignal.timeout(30000));
  const before = await list();
  assert.equal(before.length, 1);
  await writeFile(path, JSON.stringify(map));
  assert.deepEqual(await list(), [
    {
      ...before[0],
      mapSteps: [
        { ...edit, key: "edit" },
        { ...close, key: "close" },
        { ...edit, key: "edit" },
      ],
    },
  ]);
});

test("recording is opt-in for unambiguous journeys and is never inherited by discovery", async (t) => {
  const { load } = await fixture(t);
  const disabled = pair("one", { desktopTrace: true });
  assert.equal(attachProjectMap([disabled], await load(map))[0]?.desktopTrace, undefined);
  const recording = await load({ ...map, desktopTrace: true });
  assert.equal(attachProjectMap([pair("two")], recording)[0]?.desktopTrace, true);
  assert.equal(
    attachProjectMap([pair("three", { disposition: "skip" })], recording)[0]?.desktopTrace,
    undefined,
  );
  assert.equal(projectEnvironment({ RELAY_E2E_TRACE: "1" }).RELAY_E2E_TRACE, undefined);
  await assert.rejects(load({ ...map, desktopTrace: "on" }), /desktopTrace must be a boolean/);
  await assert.rejects(
    runE2EProject({
      trust: "trusted-project",
      projectRoot: "unused",
      background: true,
      desktopTrace: true,
    }),
    /foreground/,
  );
});
