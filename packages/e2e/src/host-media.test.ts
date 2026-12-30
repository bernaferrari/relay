import assert from "node:assert/strict";
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import type { Artifact } from "./artifacts.js";
import { fingerprint, runnerVersion, sha, type FleetPlan } from "./fleet-plan.js";
import { evidence, part, type Receipt } from "./fleet-report.js";
import { syncApproved } from "./host-media-sync.js";
import { publishMedia } from "./host-media.js";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const capture = "screenshot-test-ba60f9b971287697/attempt-1/screenshots/001-fixture.png";
const image: Artifact = {
  id: "attempt:artifact:0",
  kind: "screenshot",
  mediaType: "image/png",
  redaction: "complete",
  producer: { kind: "step", stepId: "screenshot" },
  path: capture,
  sha256: sha(png),
  size: png.length,
};

async function worker(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "relay-captures-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = join(root, "project"),
    run = join(root, "receipts");
  const options = { run, project, destination: join(root, "media"), logs: false, index: 1 };
  const dir = part(run, 1);
  const artifactDirectory = ".relay/fleet-f12345";
  // E2E 0.26 stores paths relative to output/results, beside the report.
  const results = join(project, artifactDirectory, "results");
  const source = join(results, capture);
  await mkdir(dirname(source), { recursive: true });
  await mkdir(dir, { recursive: true });
  await writeFile(source, png);
  const createdAt = Date.UTC(2026, 0, 4);
  const plan: FleetPlan = {
    version: 1,
    runner: runnerVersion,
    machines: 1,
    target: "web",
    createdAt,
    deadline: createdAt + 180000,
    projectDigest: sha("project"),
    artifactDigest: sha("build"),
    inventoryDigest: sha("inventory"),
    shards: [{ index: 1, ids: ["case"], estimateMs: 2000 }],
  };
  const planDigest = fingerprint(plan);
  await writeFile(join(run, "plan.json"), JSON.stringify({ plan, digest: planDigest }));
  const startedAt = createdAt + 100,
    finishedAt = startedAt + 1000;
  const stamp = new Date(startedAt).toISOString();
  async function record(artifacts: Artifact[]) {
    const report = JSON.stringify({
      schemaVersion: "report-1",
      run: {
        specVersion: "0.1",
        id: "one",
        runner: { name: "e2e", version: runnerVersion },
        startedAt: stamp,
        finishedAt: new Date(finishedAt).toISOString(),
        status: "passed",
        exitCode: 0,
        shard: { index: 1, total: 1 },
        targets: [{ id: plan.target }],
        errors: [],
        serialGroups: [],
        summary: {
          discovered: 1,
          selected: 1,
          executed: 1,
          passed: 1,
          failed: 0,
          interrupted: 0,
          flaky: 0,
          skipped: 0,
        },
        results: [
          {
            id: "case",
            testId: "tests/private.e2e.ts::Screenshot",
            kind: "test",
            targetId: plan.target,
            file: "tests/private.e2e.ts",
            titlePath: ["Screenshot"],
            selected: true,
            status: "passed",
            attempts: [
              {
                id: "attempt",
                index: 0,
                status: "passed",
                startedAt: stamp,
                durationMs: 1000,
                cleanup: "complete",
                secondaryErrors: [],
                artifacts,
                steps: [
                  {
                    id: "screenshot",
                    api: "app.screenshot",
                    status: "passed",
                    artifacts: [image.id],
                  },
                ],
              },
            ],
          },
        ],
      },
    });
    const receipt: Receipt = {
      planDigest,
      sha256: sha(report),
      startedAt,
      finishedAt,
      slot: 1,
      exitCode: 0,
      artifactDirectory,
    };
    await writeFile(evidence(dir), report);
    await writeFile(join(dir, "result.json"), JSON.stringify(receipt));
    return (file: Artifact) =>
      join(options.destination, [planDigest, receipt.sha256, file.sha256].join("-"));
  }
  return { root, dir, source, results, options, record };
}

test("publishing uses native capture paths and private content-addressed files, with logs by explicit opt-in", async (t) => {
  const { options, results, record } = await worker(t);
  const bytes = Buffer.from("redacted status");
  const log = {
    ...image,
    id: "log",
    kind: "log" as const,
    mediaType: "text/plain",
    path: "screen.txt",
    size: bytes.length,
    sha256: sha(bytes),
  };
  await writeFile(join(results, log.path), bytes);
  const output = await record([
    image,
    log,
    { ...image, id: "same-image" },
    { ...image, id: "incomplete", redaction: "incomplete", path: "hidden.png" },
    {
      ...image,
      id: "movie",
      kind: "video",
      mediaType: "video/webm",
      redaction: "incomplete",
      path: "video.webm",
    },
    { ...image, id: "untrusted", kind: "download", path: "data.png" },
    { ...image, id: "untyped", mediaType: "text/html" },
    { ...image, id: "external", path: undefined, url: "https://unreachable.example.test" },
  ]);
  assert.deepEqual(await publishMedia(options), { published: 1, skipped: 6, bytes: png.length });
  assert.deepEqual(await readFile(output(image)), png);
  assert.equal((await stat(options.destination)).mode & 0o777, 0o700);
  assert.equal((await stat(output(image))).mode & 0o777, 0o600);
  await assert.rejects(stat(output(log)), { code: "ENOENT" });
  for (let pass = 0; pass < 2; pass++) {
    assert.deepEqual(await publishMedia({ ...options, logs: true }), {
      published: 2,
      skipped: 5,
      bytes: png.length + bytes.length,
    });
    assert.deepEqual(await readFile(output(log)), bytes);
  }
  for (const name of await readdir(options.destination))
    assert.match(name, /^([a-f0-9]{64}-){2}[a-f0-9]{64}$/);
});

test("a modified report, mismatched capture digest or incorrect file size cannot be published", async (t) => {
  const { options, dir, record } = await worker(t);
  await record([image]);
  await writeFile(evidence(dir), "{}");
  await assert.rejects(publishMedia(options), /receipt/);
  await assert.rejects(stat(options.destination), { code: "ENOENT" });
  for (const item of [
    { ...image, sha256: sha("wrong") },
    { ...image, size: png.length + 1 },
  ]) {
    await record([item]);
    await assert.rejects(publishMedia(options), /size and digest/);
    assert.deepEqual(await readdir(options.destination), []);
  }
});

test("relative traversal, absolute paths, symlinks and hard links cannot expose other files", async (t) => {
  const { root, options, results, record } = await worker(t);
  const privateFile = join(root, "private.png");
  await writeFile(privateFile, png);
  await symlink(privateFile, join(results, "link.png"));
  await symlink(root, join(results, "escape"), "dir");
  await link(privateFile, join(results, "hard.png"));
  for (const path of [
    "../private.png",
    "..\\private.png",
    privateFile,
    "link.png",
    "escape/private.png",
    "hard.png",
  ]) {
    await record([{ ...image, path }]);
    await assert.rejects(publishMedia(options), /Unsafe capture path/);
    assert.deepEqual(await readdir(options.destination), []);
  }
});

test("publishing rejects unsafe destinations and never replaces a previous file", async (t) => {
  const { root, options, record } = await worker(t);
  const output = (await record([image]))(image);
  const external = join(root, "untouched");
  await mkdir(external, { mode: 0o700 });
  await symlink(external, options.destination, "dir");
  for (const destination of [
    options.destination,
    join(options.project, "captures"),
    join(options.run, "captures"),
  ])
    await assert.rejects(publishMedia({ ...options, destination }));
  assert.deepEqual(await readdir(external), []);
  await rm(options.destination);
  await mkdir(options.destination, { mode: 0o700 });
  await chmod(options.destination, 0o755);
  await assert.rejects(publishMedia(options));
  await chmod(options.destination, 0o700);
  const previous = join(external, "existing.png");
  await writeFile(previous, png, { mode: 0o600 });
  await symlink(previous, output);
  await assert.rejects(publishMedia(options));
  await rm(output);
  await link(previous, output);
  await assert.rejects(publishMedia(options));
  await rm(output);
  await writeFile(output, "prior bytes", { mode: 0o600 });
  await assert.rejects(publishMedia(options));
  assert.equal(await readFile(output, "utf8"), "prior bytes");
  assert.deepEqual(await readFile(previous), png);
});

test("a reviewed batch syncs only approved screenshots once and honors gateway retention", async (t) => {
  const { root, options, results, record } = await worker(t);
  const gateway = join(root, "gateway");
  await mkdir(gateway, { mode: 0o700 });
  const log = Buffer.from("private");
  await writeFile(join(results, "step.txt"), log);
  const name = await record([
    image,
    {
      ...image,
      kind: "log",
      id: "log",
      mediaType: "text/plain",
      path: "step.txt",
      sha256: sha(log),
      size: log.length,
    },
    { ...image, id: "hidden", redaction: "incomplete", path: "private.png" },
  ]);
  const stage = options.destination;
  await publishMedia({ ...options, logs: true });
  const noop = { batches: 0, images: 0, bytes: 0, failed: 0 };
  assert.deepEqual(await syncApproved(stage, gateway), noop);
  await assert.rejects(publishMedia({ ...options, logs: true, stageScreenshots: true }));
  assert.deepEqual(await publishMedia({ ...options, stageScreenshots: true }), {
    staged: 1,
    skipped: 2,
    bytes: png.length,
  });
  assert.deepEqual(await syncApproved(stage, gateway), {
    batches: 1,
    images: 1,
    bytes: png.length,
    failed: 0,
  });
  const filename = name(image).slice(stage.length + 1);
  assert.deepEqual(await readdir(gateway), [filename]);
  const transferred = join(gateway, filename);
  assert.deepEqual(await readFile(transferred), png);
  assert.equal((await stat(transferred)).mode & 0o777, 0o600);
  assert.deepEqual(await syncApproved(stage, gateway), noop);
  await rm(transferred);
  assert.deepEqual(await syncApproved(stage, gateway), noop);
  assert.deepEqual(await readdir(gateway), []);
});

test("approval sync rejects changed, linked and public inputs and never overwrites existing captures", async (t) => {
  const { root, options, record } = await worker(t);
  const gateway = join(root, "gateway");
  await mkdir(gateway, { mode: 0o700 });
  const stage = options.destination;
  const file = (await record([image]))(image);
  await publishMedia({ ...options, stageScreenshots: true });
  await assert.rejects(syncApproved(stage, stage));
  await chmod(gateway, 0o755);
  await assert.rejects(syncApproved(stage, gateway));
  await chmod(gateway, 0o700);
  const failed = { batches: 0, images: 0, bytes: 0, failed: 1 };
  const marker = join(
    stage,
    (await readdir(stage)).find((name) => name.endsWith(".approved"))!,
  );
  const approval = await readFile(marker);
  await writeFile(marker, "{}");
  assert.deepEqual(await syncApproved(stage, gateway), failed);
  await writeFile(marker, approval);
  await writeFile(file, "different");
  assert.deepEqual(await syncApproved(stage, gateway), failed);
  await writeFile(file, png);
  await chmod(file, 0o644);
  assert.deepEqual(await syncApproved(stage, gateway), failed);
  await chmod(file, 0o600);
  const linkName = join(root, "alias");
  await link(file, linkName);
  assert.deepEqual(await syncApproved(stage, gateway), failed);
  assert.deepEqual(await readdir(gateway), []);
  await rm(linkName);
  const external = join(gateway, file.slice(stage.length + 1));
  await writeFile(external, "preexisting", { mode: 0o600 });
  assert.deepEqual(await syncApproved(stage, gateway), failed);
  assert.equal(await readFile(external, "utf8"), "preexisting");
  await rm(external);
  assert.equal((await syncApproved(stage, gateway)).images, 1);
});

test("a redaction label alone cannot make arbitrary bytes a screenshot", async (t) => {
  const { root, options, source, record } = await worker(t);
  const bytes = Buffer.from("private data");
  await writeFile(source, bytes);
  await record([{ ...image, size: bytes.length, sha256: sha(bytes) }]);
  await publishMedia({ ...options, stageScreenshots: true });
  const gateway = join(root, "gateway");
  await mkdir(gateway, { mode: 0o700 });
  assert.equal((await syncApproved(options.destination, gateway)).failed, 1);
  assert.deepEqual(await readdir(gateway), []);
});
