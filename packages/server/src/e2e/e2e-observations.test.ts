import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { mkdir, mkdtemp, rm, writeFile, readFile, symlink, unlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { FinishedRun } from "@relay/e2e";
import { e2eExecutionSchema, e2eOperationInputSchemas } from "@relay/protocol";
import { finding, readMovie, retainObservations } from "./e2e-observations.js";
import { createE2EProjectService } from "./e2e-project-service.js";

const id = "a".repeat(64);
const start = Date.now();
const report = {
  run: {
    results: [
      {
        id,
        selected: true,
        attempts: [
          { index: 0 },
          { index: 1, startedAt: new Date(start).toISOString(), durationMs: 4000 },
        ],
      },
    ],
  },
} as unknown as FinishedRun["report"];
const trace = {
  version: 1,
  mode: "trace",
  platform: "macOS 27.3.0 arm64",
  build: "3.38.0-pre.10.patch.0",
  startedAt: start,
  endedAt: start + 4000,
  samples: [{ at: start + 500, cpuPercent: 188, rssBytes: 200 }],
  states: [{ at: start + 100, id: "b".repeat(16), controls: 5, disabled: 1, roles: { button: 5 } }],
  video: { path: "desktop-window.mp4", startedAt: start + 200, endedAt: start + 3000 },
};
const bytes = Buffer.from("0000ftyp00000000");
async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "relay-evidence-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const attempt = join(root, "results", "demo-" + id.slice(0, 16), "attempt-2");
  const storage = join(root, "executions", "demo", "movies");
  await mkdir(attempt, { recursive: true });
  const movie = join(attempt, "desktop-window.mp4");
  const metadata = join(attempt, "desktop-trace.json");
  await writeFile(movie, bytes);
  await writeFile(metadata, JSON.stringify(trace));
  return {
    root,
    storage,
    movie,
    metadata,
    read: (record = true) => retainObservations(root, storage, report, record),
  };
}
test("recording gaps and fixed diagnostics are safe to display, arbitrary issue strings stay local", async (t) => {
  const f = await fixture(t);
  const video = { ...trace.video, coveredFrames: 2 };
  await writeFile(f.metadata, JSON.stringify({ ...trace, video }));
  assert.deepEqual((await f.read())[id]?.observation.video, video);
  const known = "Another window covered the test window.";
  for (const issue of [known, "private caption"]) {
    await writeFile(f.metadata, JSON.stringify({ ...trace, video: undefined, issue }));
    assert.equal(
      (await f.read())[id]?.observation.issue,
      issue === known ? known : "Some diagnostics are unavailable.",
    );
  }
});

test("only an explicitly recorded, owned result can return retained movie bytes", async (t) => {
  const f = await fixture(t);
  assert.deepEqual(await f.read(false), {});
  const observations = await f.read();
  assert.deepEqual(observations[id]?.observation, trace);
  const digest = observations[id]!.videoHash!;
  const owner = { projectId: "workspace", ownerId: "reviewer" };
  const record = {
    id: "demo",
    projectId: "demo",
    scope: owner,
    status: "complete",
    runIds: ["row"],
    caseIndex: [{ caseId: id, runId: "row", status: "succeeded" }],
    startedAt: start,
    observations,
    launchMode: "trace",
    logs: "",
  };
  await writeFile(join(f.storage, "..", "execution.json"), JSON.stringify(record));
  const service = createE2EProjectService(f.root);
  const visible = await service.list(owner);
  assert.equal(visible.executions.length, 1);
  assert.ok(!JSON.stringify(visible).includes(digest));
  assert.ok(!JSON.stringify(visible).includes("samples"));
  e2eExecutionSchema.parse(visible.executions[0]);
  await assert.rejects(
    service.movie("demo", id, { ...owner, ownerId: "other" }),
    /another workspace/,
  );
  await assert.rejects(service.movie("demo", "b".repeat(64), owner), /unavailable/);
  assert.deepEqual(await service.movie("demo", id, owner), bytes);
  await writeFile(join(f.storage, digest + ".mp4"), Buffer.from("0000ftypchanged"));
  await assert.rejects(readMovie(f.storage, digest), /no longer matches/);
});
test("rejects links, wrong attempts, raw accessibility text and unrelated timings", async (t) => {
  const f = await fixture(t);
  const raw = await readFile(f.metadata);
  await unlink(f.movie);
  await symlink(f.metadata, f.movie);
  const value = await f.read();
  assert.equal(value[id]?.observation.video, undefined);
  assert.ok(value[id]?.observation.issue);
  for (const item of [
    { ...trace, startedAt: start - 6000 },
    { ...trace, video: { ...trace.video, path: "../movie.mp4" } },
    { ...trace, samples: [{ ...trace.samples[0], at: start + 7000 }] },
    { ...trace, states: [{ ...trace.states[0], roles: { secret: 1 } }] },
    { ...trace, states: [{ ...trace.states[0], name: "private input" }] },
    { ...trace, mode: "metadata" },
  ]) {
    await writeFile(f.metadata, JSON.stringify(item));
    assert.deepEqual(await f.read(), {});
  }
  await unlink(f.metadata);
  const first = join(f.metadata, "..", "..", "attempt-1");
  await mkdir(first);
  await writeFile(join(first, "desktop-trace.json"), raw);
  assert.deepEqual(await f.read(), {});
  await symlink(join(first, "desktop-trace.json"), f.metadata);
  assert.deepEqual(await f.read(), {});
});
test("classifies observable failure signals and rejects incompatible launch options", () => {
  assert.equal(
    finding(
      "Unlock this Mac and return to the runner’s desktop session before replay.",
      "product-failure",
    ),
    "environment",
  );
  assert.equal(finding("Unsafe starting state. A draft is not empty", undefined), "precondition");
  assert.equal(finding("Cannot interact in background", undefined), "background");
  assert.equal(finding("expect.toBeVisible failed\nlocator: private data", undefined), "assertion");
  assert.equal(finding("unknown error", undefined), "unknown");
  assert.equal(
    e2eOperationInputSchemas["e2e.project.run"].safeParse({
      projectId: "x",
      desktopTrace: true,
      background: true,
    }).success,
    false,
  );
});
