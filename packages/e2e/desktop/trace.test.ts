import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { embeddedDesktop } from "./engine.js";
import { beginTrace, stateOf, type DesktopTrace } from "./trace.js";

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "relay-desktop-trace-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const read = async (): Promise<DesktopTrace> =>
    JSON.parse(await readFile(join(dir, "desktop-trace.json"), "utf8"));
  return { dir, read };
}

const button = { role: "button", hidden: false, disabled: false, parent: -1 };
const video = { path: "desktop-window.mp4" as const, startedAt: 1, endedAt: 100 };

test("state identity ignores content, hidden descendants and unknown provider fields", () => {
  const content = { ...button, name: "Alice", value: "102031", testId: "secret" };
  const hidden = { ...content, hidden: true };
  const state = stateOf([hidden, { ...content, role: "Alice" }, content], 1);
  assert.deepEqual(state, stateOf([button], 1));
  assert.match(state.id, /^[0-9a-f]{16}$/);
  assert.doesNotMatch(JSON.stringify(state), /Alice|102031|secret/);
  assert.notEqual(state.id, stateOf([{ ...button, disabled: true }], 1).id);
});

test("metadata mode retains one nonempty state and cannot promote any recording", async (t) => {
  const { dir, read } = await fixture(t);
  const capture = await beginTrace(dir, false);
  assert.equal(capture.moviePath, undefined);
  capture.identify({ platform: "macOS 27.3.0 arm64", release: "3.36.4", build: "123" });
  capture.observe([]);
  capture.observe([button]);
  capture.observe([{ ...button, disabled: true }]);
  await capture.finish({ video, samples: [{ at: 1, cpuPercent: 50, rssBytes: 100 }] });
  const report = await read();
  assert.equal(report.mode, "metadata");
  assert.equal(report.platform, "macOS 27.3.0 arm64");
  assert.equal(report.build, "3.36.4 (123)");
  assert.equal(report.states.length, 1);
  assert.equal(report.samples.length, 0);
  assert.equal(report.video, undefined);
  assert.equal((await stat(join(dir, "desktop-trace.json"))).mode & 0o777, 0o600);
});

test("trace records changed layouts and cleans staging before returning", async (t) => {
  const { dir, read } = await fixture(t);
  const capture = await beginTrace(dir, true);
  await writeFile(capture.moviePath!, "recording");
  capture.observe([button]);
  capture.observe([button]);
  capture.observe([{ ...button, disabled: true }]);
  await capture.finish({ video, samples: [] });
  const report = await read();
  assert.equal(report.mode, "trace");
  assert.equal(report.states.length, 2);
  assert.equal(report.states[1].disabled, 1);
  assert.deepEqual(report.video, video);
  assert.deepEqual((await readdir(dir)).sort(), ["desktop-trace.json", "desktop-window.mp4"]);
  assert.equal((await stat(join(dir, video.path))).mode & 0o777, 0o600);
});

test("discard an interrupted recording without storing untrusted build strings", async (t) => {
  const { dir, read } = await fixture(t);
  const capture = await beginTrace(dir, true);
  capture.identify({ build: "/Users/secret", platform: "person's Mac" });
  await writeFile(capture.moviePath!, "partial");
  await capture.finish();
  assert.deepEqual(await readdir(dir), ["desktop-trace.json"]);
  const report = await read();
  assert.equal(report.video, undefined);
  assert.equal(report.build, undefined);
  assert.equal(report.platform, "macOS");
  assert.ok(report.issue);
});

test("a staged symlink cannot become a movie", async (t) => {
  const { dir } = await fixture(t);
  const capture = await beginTrace(dir, true);
  await symlink(import.meta.filename, capture.moviePath!);
  await assert.rejects(capture.finish({ video, samples: [] }), /Invalid desktop movie/);
  assert.deepEqual(await readdir(dir), []);
});

test("background trace requests fail before invoking the desktop helper", () => {
  const before = process.env.RELAY_E2E_TRACE;
  try {
    process.env.RELAY_E2E_TRACE = "1";
    assert.throws(() => embeddedDesktop({ attach: "interact", background: true }), /foreground/);
  } finally {
    if (before === undefined) delete process.env.RELAY_E2E_TRACE;
    else process.env.RELAY_E2E_TRACE = before;
  }
});
