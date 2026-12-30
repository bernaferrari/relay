import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { crc32 } from "node:zlib";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { PNG } from "pngjs";
import { journeys, routes } from "../examples/cursor-ide/navigation.js";
import { challenge } from "../examples/cursor-ide/telemetry.js";
import { runnerVersion, sha } from "../src/fleet-plan.js";
import { parseIDEReport, writeIDEMap, writeShowcase } from "./ide-showcase.js";
import { prepareIDEFrames } from "./ide-frames.js";

const secret = "<script>PRIVATE_PROMPT</script>";
const time = (ms: number) => new Date(Date.UTC(2026, 0, 1) + ms).toISOString();

function report(name: keyof typeof journeys, factor = 1) {
  const journey = journeys[name];
  const sample = challenge("1234ABCD");
  const transcript = 'getByRole("group", name: "Chat transcript") >> ';
  const labels: Partial<Record<keyof typeof routes, string>> = {
    send: transcript + 'getByText("' + sample.prompt + '")',
    reopenChat: transcript + 'getByText("' + sample.prompt + '")',
    result: transcript + 'getByRole("group", name: "Agent") >> getByText("' + sample.answer + '")',
    projectCloud: 'getByRole("combobox", name: "Run on Cloud")',
  };
  const steps = journey.steps.flatMap((route, i) => {
    const startedAt = time(1000 + i * 200 * factor);
    return [
      {
        kind: "step",
        api: "test.step",
        label: routes[route].action,
        index: 2 * i,
        startedAt,
        status: "passed",
        durationMs: 150 * factor,
      },
      {
        kind: "assertion",
        api: "expect.toBeVisible",
        label: labels[route] ?? secret,
        index: 2 * i + 1,
        parent: 2 * i,
        startedAt,
        status: "passed",
        durationMs: 100 * factor,
      },
    ];
  });
  const attempt = {
    index: 0,
    status: "passed",
    startedAt: time(1000),
    durationMs: 3000 * factor,
    cleanup: "complete",
    secondaryErrors: [],
    steps,
  };
  return {
    schemaVersion: "report-1",
    run: {
      id: secret + name + factor,
      runner: { name: "e2e", version: runnerVersion },
      specVersion: "0.1",
      targets: [{ id: secret, platform: "macos" }],
      serialGroups: [],
      errors: [],
      startedAt: time(0),
      finishedAt: time(5000 * factor),
      durationMs: 5000 * factor,
      status: "passed",
      exitCode: 0,
      summary: {
        discovered: 1,
        selected: 1,
        executed: 1,
        passed: 1,
        failed: 0,
        flaky: 0,
        skipped: 0,
        interrupted: 0,
      },
      results: [
        {
          id: secret,
          kind: "test",
          targetId: secret,
          titlePath: [journey.title],
          file: secret,
          platform: "macos",
          selected: true,
          status: "passed",
          attempts: [attempt],
        },
      ],
    },
  };
}

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "ide-showcase-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const out = join(dir, "results.html");
  async function prepare(...inputs: ReturnType<typeof report>[]) {
    const args = ["--out", out];
    for (const [index, input] of inputs.entries()) {
      const path = join(dir, index + ".json");
      await writeFile(path, JSON.stringify(input));
      args.push("--report", path);
    }
    return args;
  }
  async function generate(...inputs: ReturnType<typeof report>[]) {
    await writeShowcase(await prepare(...inputs));
    return readFile(out, "utf8");
  }
  return { dir, out, generate, prepare };
}

test("the interactive map keeps planned branches separate from observed actions and preserves loops", async (t) => {
  const { out, prepare, dir } = await fixture(t);
  const args = await prepare(report("cancel"), report("send"));
  await writeIDEMap(args, async (cases) => {
    assert.equal(cases.length, Object.keys(journeys).length);
    const cancel = cases.find((c) => c.id === "cancel")!;
    assert.equal(cancel.group, "Projects");
    assert.equal(cancel.title, "Cancel a draft");
    assert.equal(cancel.durationMs, 3000);
    assert.deepEqual(
      cancel.steps.map((s) => s.key),
      journeys.cancel.steps,
    );
    assert.equal(cancel.steps[0].actions?.[0].label, "Check visibility");
    assert.equal(cancel.steps[0].actions?.[0].durationMs, 100);
    assert.equal(cases.find((c) => c.id === "send")?.status, "passed");
    const missing = cases.find((c) => c.id === "reopen")!;
    assert.equal(missing.executions, 0);
    assert.equal(missing.status, "planned");
    assert.ok(
      missing.steps.every((s) => s.status === "planned" && !s.actions && !("durationMs" in s)),
    );
    return JSON.stringify(cases);
  });
  const published = await readFile(out, "utf8");
  assert.doesNotMatch(
    published,
    /PRIVATE_PROMPT|Synthetic telemetry QA|42\/14\/OK|1234ABCD|getByRole/,
  );
  assert.ok(!published.includes(dir));
  assert.equal((await stat(out)).mode & 0o777, 0o600);
  await assert.rejects(
    writeIDEMap(args, async () => "replacement"),
    { code: "EEXIST" },
  );
});

test("the map uses the latest run even if it failed mid-journey and was supplied first", async (t) => {
  const { prepare } = await fixture(t);
  const recent = report("cloud", 2);
  recent.run.startedAt = time(710);
  const { run } = recent;
  const row = run.results[0];
  const attempt = row.attempts[0];
  run.status = row.status = attempt.status = "failed";
  run.exitCode = 1;
  run.summary.passed = 0;
  run.summary.failed = 1;
  attempt.steps.length = 4;
  attempt.steps[2].status = attempt.steps[3].status = "failed";
  const args = await prepare(recent, report("cloud"));
  await writeIDEMap(args, async (cases, history) => {
    const cloud = cases.find((c) => c.id === "cloud")!;
    assert.equal(cloud.status, "failed");
    assert.equal(cloud.executions, 2);
    assert.equal(cloud.finishedAt, Date.parse(run.finishedAt));
    assert.deepEqual(
      cloud.steps.slice(0, 3).map((s) => s.status),
      ["passed", "failed", "planned"],
    );
    assert.equal(cloud.steps[1].actions?.[0].status, "failed");
    assert.equal(cloud.steps[2].actions, undefined);
    assert.deepEqual(
      history.map((h) => h.status),
      ["failed", "passed"],
    );
    assert.deepEqual(
      history.map((h) => h.startedAt),
      [Date.parse(time(710)), Date.parse(time(0))],
    );
    assert.equal(history[0].finishedAt, Date.parse(run.finishedAt));
    assert.equal(history[0].durationMs, run.durationMs);
    assert.equal(history[0].id, sha(JSON.stringify(recent)));
    assert.equal(history[0].cases.length, 1);
    assert.equal(history[0].cases[0].steps[2].status, "planned");
    assert.equal(history[1].cases[0].steps[2].status, "passed");
    assert.equal(history[1].cases[0].executions, 1);
    return "ok";
  });
});

test("the map CLI bundles the production viewer and pins its exact script and style bytes", async (t) => {
  const { prepare, out, dir } = await fixture(t);
  const entry = fileURLToPath(new URL("../../../scripts/export-ide-map.mts", import.meta.url));
  const args = await prepare(report("send"), report("reopen", 2));
  await promisify(execFile)(process.execPath, ["--import", "tsx", entry, ...args]);
  const html = await readFile(out, "utf8");
  assert.doesNotMatch(
    html,
    /PRIVATE_PROMPT|Synthetic telemetry QA|42\/14\/OK|1234ABCD|<script\b[^>]*\bsrc=|<link\s/i,
  );
  assert.ok(!html.includes(dir));
  assert.match(html, /data:image\/png;base64,/);
  assert.match(html, /default-src 'none'/);
  assert.equal(html.match(/<\/script>/gi)?.length, 3);
  const data = html.match(/<script id="cases" type="application\/json">([^<]+)<\/script>/)?.[1];
  assert.ok(data);
  assert.equal(JSON.parse(data).length, Object.keys(journeys).length);
  const history = html.match(
    /<script id="history" type="application\/json">([^<]+)<\/script>/,
  )?.[1];
  assert.ok(history);
  assert.deepEqual(
    JSON.parse(history).map((run: { cases: { id: string }[] }) => run.cases.map((c) => c.id)),
    [["reopen"], ["send"]],
  );
  for (const tag of ["script", "style"]) {
    const content = html.match(new RegExp("<" + tag + ">([\\s\\S]*?)</" + tag + ">"))?.[1];
    assert.ok(content);
    const hash = createHash("sha256").update(content).digest("base64");
    assert.ok(html.includes(tag + "-src 'sha256-" + hash + "'"));
  }
});

test("the offline file publishes reviewed routes and timings without raw evidence", async (t) => {
  const { generate, out, dir } = await fixture(t);
  const input = report("cancel");
  input.run.results[0].attempts[0].steps[1].api = secret;
  const html = await generate(input);
  assert.match(html, /Cursor IDE/);
  assert.match(html, /Cancel a draft/);
  assert.match(html, /Other runner action/);
  assert.match(html, /Check visibility/);
  assert.match(html, /Not covered/);
  assert.match(html, /data:image\/png;base64,/);
  assert.match(html, /default-src 'none'/);
  assert.match(html, /1 Jan 2026 · 00:00:05 UTC/);
  assert.ok(html.includes(sha(JSON.stringify(input))));
  assert.ok(
    html.includes(routes.cancel.from) &&
      html.includes(routes.cancel.to) &&
      html.includes(routes.cancel.check),
  );
  assert.match(html, /Navigation map/);
  assert.match(html, /4 routes · 3 starting states/);
  assert.match(html, /<code>nameDraft<\/code>/);
  assert.equal(html.split(routes.draft.action).length - 1, 3);
  assert.doesNotMatch(
    html,
    /PRIVATE_PROMPT|<script|https?:\/\/|expect\.toBeVisible|Verify a telemetry result/,
  );
  assert.ok(!html.includes(dir));
  assert.equal((await stat(out)).mode & 0o777, 0o600);
});

test("repeated cases summarize test, step and action durations separately from the full runner time", async (t) => {
  const { generate } = await fixture(t);
  const html = await generate(report("cancel"), report("cancel", 2));
  assert.match(html, /Runner wall time<\/dt><dd>15\.000 s/);
  assert.match(html, /4\.500 s<small>2× · 3\.000 s – 6\.000 s/);
  assert.match(html, /225 ms<small>2× · 150 ms – 300 ms/);
  assert.match(html, /150 ms<small>2× · 100 ms – 200 ms/);
});

test("cloud round trip spans send start to answer verification end, excluding a later reopen", async (t) => {
  const { generate } = await fixture(t);
  const html = await generate(report("send"), report("reopen", 2));
  assert.match(html, /Cloud round trip<\/dt><dd><span class="time">350 ms/);
  assert.match(html, /matched the expected response/);
  assert.match(html, /Cloud worker execution was not inspected/);
  assert.ok(html.includes(challenge("1234ABCD").answer));
  assert.match(html, /verified after reopening/);
  assert.doesNotMatch(html, /PRIVATE_PROMPT|Synthetic telemetry QA|42\/14\/OK/);
  const other = await fixture(t);
  assert.match(await other.generate(report("reopen")), /Not covered/);
});

test("a green result alone cannot certify an arbitrary reply, a user echo or a different prompt", async (t) => {
  const { generate } = await fixture(t);
  for (const [before, after] of [
    ["sum 71", "sum 72"],
    ['name: "Agent"', 'name: "User"'],
    ["42/14/OK", "42/99/OK"],
    ["Run on Cloud", "Run locally"],
  ]) {
    const data = JSON.stringify(report("send"));
    const changed = data.replace(
      JSON.stringify(before).slice(1, -1),
      JSON.stringify(after).slice(1, -1),
    );
    assert.notEqual(changed, data);
    await assert.rejects(generate(JSON.parse(changed)));
  }
});

test("each saved conversation must prove the original request and the matching Agent reply", () => {
  for (const name of ["reopen", "freshAfterReview"] as const) {
    const data = JSON.stringify(report(name));
    const parse = (json: string) => parseIDEReport(Buffer.from(json), new Set(), true);
    assert.doesNotThrow(() => parse(data));
    for (const [before, after] of [
      ["sum 71", "sum 72"],
      ["42/14/OK", "42/99/OK"],
      ['name: "Agent"', 'name: "User"'],
    ] as const) {
      const changed = data.replace(
        JSON.stringify(before).slice(1, -1),
        JSON.stringify(after).slice(1, -1),
      );
      assert.notEqual(changed, data);
      assert.throws(() => parse(changed));
    }
  }
});

test("a partial failed attempt remains visible and never certifies a matching reply", async (t) => {
  const { generate } = await fixture(t);
  const input = report("send");
  const { run } = input;
  const result = run.results[0];
  const attempt = result.attempts[0];
  run.status = result.status = attempt.status = "failed";
  run.exitCode = 1;
  run.summary.passed = 0;
  run.summary.failed = 1;
  attempt.steps.length = 4;
  attempt.steps[2].status = attempt.steps[3].status = "failed";
  Object.assign(attempt, { error: { message: secret } });
  const html = await generate(input);
  assert.match(html, /Review needed/);
  assert.match(html, /Unverified/);
  assert.doesNotMatch(html, /PRIVATE_PROMPT|matched the expected response|All tests passed/);
});

test("renaming an unselected test does not invalidate an older single-test run", () => {
  const input = report("reopen");
  const row = input.run.results[0];
  const other = {
    ...row,
    id: "retired",
    titlePath: ["Old private title"],
    selected: false,
    status: "skipped",
    attempts: [] as typeof row.attempts,
  };
  input.run.summary.discovered++;
  input.run.results.push(other);
  const parse = () => parseIDEReport(Buffer.from(JSON.stringify(input)), new Set(), true);
  const summary = parse();
  assert.equal(summary.tests.length, 1);
  assert.doesNotMatch(JSON.stringify(summary), /Old private title/);
  other.attempts = row.attempts;
  assert.throws(parse);
  other.selected = true;
  other.status = "passed";
  assert.throws(parse);
});

test("reject unknown or inconsistent evidence, including duplicate runs and partial passes", async (t) => {
  const { generate, out } = await fixture(t);
  const bad = report("send");
  const row = bad.run.results[0];
  const attempt = row.attempts[0];
  await assert.rejects(generate(bad, bad));
  for (const [target, patch] of [
    [row, { titlePath: [secret] }],
    [attempt.steps[0], { label: secret }],
    [attempt.steps[1], { parent: 123 }],
    [attempt.steps[1], { api: "app.screenshot" }],
    [attempt.steps[1], { durationMs: -10 }],
    [attempt.steps[1], { status: "failed" }],
    [attempt, { cleanup: "failed" }],
    [attempt, { steps: attempt.steps.slice(0, -2) }],
    [row, { attempts: [attempt, attempt] }],
    [bad.run.summary, { passed: 0 }],
    [row, { platform: "web" }],
  ] as const) {
    const original = { ...target };
    Object.assign(target, patch);
    await assert.rejects(generate(bad));
    Object.assign(target, original);
  }
  await assert.rejects(stat(out), { code: "ENOENT" });
});

test("only absolute paths and new HTML destinations are accepted", async (t) => {
  const { generate, dir, out } = await fixture(t);
  const html = await generate(report("create"));
  await assert.rejects(generate(report("send")), { code: "EEXIST" });
  assert.equal(await readFile(out, "utf8"), html);
  const file = join(dir, "0.json");
  const link = join(dir, "link.json");
  await symlink(file, link);
  for (const [input, output] of [
    [file, "relative.html"],
    ["relative.json", out],
    [file, join(dir, "wrong.txt")],
    [link, join(dir, "new.html")],
  ]) {
    await assert.rejects(writeShowcase(["--report", input, "--out", output]));
  }
});

test("the map records interrupted attempts and unattempted cases independently", async (t) => {
  const { prepare } = await fixture(t);
  const input = report("cloud");
  const run = input.run;
  run.status = "interrupted";
  run.exitCode = 130;
  const item = run.results[0],
    attempt = item.attempts[0];
  item.status = attempt.status = "interrupted";
  attempt.steps.length = 4;
  attempt.steps[2].status = attempt.steps[3].status = "cancelled";
  const other = report("workspace").run.results[0];
  Object.assign(other, {
    id: "omitted",
    status: "skipped",
    attempts: [],
    skip: { cause: "infrastructure-unavailable", reason: secret },
  });
  run.results.push(other);
  Object.assign(run.summary, {
    passed: 0,
    selected: 2,
    discovered: 2,
    executed: 1,
    interrupted: 1,
    skipped: 1,
  });
  const args = await prepare(input);
  await assert.rejects(writeShowcase(args));
  await writeIDEMap(args, async (cases, history) => {
    assert.equal(history[0].status, "interrupted");
    assert.equal(history[0].cases.length, 2);
    const skipped = cases.find((c) => c.id === "workspace")!;
    assert.equal(skipped.status, "skipped");
    assert.equal(skipped.durationMs, undefined);
    const cancelled = cases.find((c) => c.id === "cloud")!;
    assert.equal(cancelled.status, "cancelled");
    assert.deepEqual(
      cancelled.steps.slice(0, 3).map((s) => s.status),
      ["passed", "cancelled", "planned"],
    );
    assert.doesNotMatch(JSON.stringify(history), /PRIVATE_PROMPT/);
    return "ok";
  });
});

// Small RGBA fixture with an extra text chunk. Export must preserve the visual
// image, never the ancillary data that can contain a local path or account.
const pixel = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAACklEQVR4AWPAAAAAEgABKPhxBgAAAABJRU5ErkJggg==",
  "base64",
);
function imageWithText() {
  const text = Buffer.from("tEXtComment\0" + secret);
  const block = Buffer.alloc(text.length + 8);
  block.writeUInt32BE(text.length - 4);
  text.copy(block, 4);
  block.writeUInt32BE(crc32(text), 4 + text.length);
  return Buffer.concat([pixel.subarray(0, 33), block, pixel.subarray(33)]);
}
function withFrame(bytes: Buffer) {
  const input = report("cancel");
  const attempt = input.run.results[0].attempts[0];
  // Second instance of the same action. A label or route alone is ambiguous.
  const step = { ...attempt.steps[7], index: 8, kind: "app" };
  Object.assign(step, {
    api: "app.screenshot",
    label: "draft",
    id: "shot2",
    artifacts: ["image2"],
  });
  attempt.steps.splice(8, 0, step);
  attempt.steps[9].index = 9;
  Object.assign(attempt.steps[10], { index: 10, parent: 9 });
  const image = {
    id: "image2",
    kind: "screenshot",
    path: "private/shot.png",
    mediaType: "image/png",
    redaction: "complete",
    producer: { kind: "step", stepId: "shot2" },
    size: bytes.length,
    sha256: sha(bytes),
  };
  Object.assign(attempt, { artifacts: [image] });
  return { input, image };
}

test("screenshots require explicit approval by digest, case, step occurrence and route", async (t) => {
  const { prepare, dir, out } = await fixture(t);
  const bytes = imageWithText();
  const { input } = withFrame(bytes);
  const args = await prepare(input, report("cancel", 2));
  const review = join(dir, "review");
  const pngDir = join(dir, "results", "private");
  await mkdir(pngDir, { recursive: true });
  await writeFile(join(pngDir, "shot.png"), bytes);
  await writeIDEMap(args, async (cases, history) => {
    assert.doesNotMatch(
      JSON.stringify([cases, history]),
      /data:image|shot\.png|private\/|PRIVATE_PROMPT/,
    );
    return "no frames";
  });
  await rm(out);
  await prepareIDEFrames(["--report", join(dir, "0.json"), "--out", review]);
  const path = join(review, "review.json");
  const manifest = JSON.parse(await readFile(path, "utf8"));
  assert.equal(manifest.length, 1);
  const [entry] = manifest;
  assert.equal(entry.stepIndex, 3);
  assert.equal(entry.route, "draft");
  assert.equal(entry.caseId, "cancel");
  assert.equal(entry.reportSha256, sha(JSON.stringify(input)));
  assert.equal(entry.sha256, sha(bytes));
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  const frame = join(review, entry.file);
  assert.deepEqual(await readFile(frame), bytes);
  const approved = [...args, "--approved-frames", path];
  const run = async () =>
    writeIDEMap(approved, async () => {
      throw Error("unexpected render");
    });
  const bad = [
    ...[[], null, [[0, 0, 3, 2]], [[0, 1, 1.5, 1]], [[-1, 0, 1, 1]], [[0, 0, 1, 0]]].map(
      (masks) => ({ ...entry, masks }),
    ),
    { ...entry, route: "dismiss" },
    { ...entry, stepIndex: 0 },
    { ...entry, caseId: "cloud" },
    { ...entry, reportSha256: "1".repeat(64) },
    { ...entry, file: "../shot.png" },
    { ...entry, sha256: sha(pixel) },
  ];
  for (const list of [...bad.map((e) => [e]), [entry, entry]]) {
    await writeFile(path, JSON.stringify(list));
    await assert.rejects(run(), /Invalid, unavailable or changed/);
  }
  await writeFile(path, JSON.stringify(manifest));
  await writeFile(frame, pixel);
  await assert.rejects(run(), /Invalid, unavailable or changed/);
  await rm(frame);
  await symlink(join(pngDir, "shot.png"), frame);
  await assert.rejects(run(), { code: "ELOOP" });
  await rm(frame);
  await writeFile(frame, bytes);
  await writeIDEMap(approved, async (cases, history) => {
    assert.equal(cases.find((c) => c.id === "cancel")!.steps[3].frame, undefined);
    assert.equal(history[0].cases[0].steps[3].frame, undefined);
    assert.equal(history[1].cases[0].steps[0].frame, undefined);
    assert.equal(
      history[1].cases[0].steps[3].frame,
      "data:image/png;base64," + pixel.toString("base64"),
    );
    return "verified";
  });
  await rm(out);
  await writeFile(path, JSON.stringify([{ ...entry, masks: [[0, 1, 2, 1]] }]));
  await writeIDEMap(approved, async (cases, history) => {
    const raw = history[1].cases[0].steps[3].frame!;
    const masked = Buffer.from(raw.split(",")[1], "base64");
    assert.deepEqual(
      [...PNG.sync.read(masked).data],
      [0, 0, 0, 0, 0, 0, 0, 0, 45, 50, 59, 255, 45, 50, 59, 255],
    );
    assert.doesNotMatch(masked.toString(), /PRIVATE_PROMPT/);
    assert.ok(!JSON.stringify([cases, history]).includes(pixel.toString("base64")));
    return "masked";
  });
  assert.deepEqual(await readFile(frame), bytes);
});

test("review rejects foreign, missing, incomplete or invalid screenshot evidence", async (t) => {
  const { prepare, dir } = await fixture(t);
  const { input, image } = withFrame(pixel);
  const root = join(dir, "results", "private");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "shot.png"), pixel);
  for (const patch of [
    { path: "../../outside.png" },
    { redaction: "incomplete" },
    { producer: { kind: "step", stepId: "other" } },
    { sha256: sha("other") },
    { mediaType: "image/svg+xml" },
  ]) {
    const before = { ...image };
    Object.assign(image, patch);
    await prepare(input);
    await assert.rejects(
      prepareIDEFrames(["--report", join(dir, "0.json"), "--out", join(dir, "review")]),
    );
    Object.assign(image, before);
  }
  const broken = Buffer.concat([pixel, Buffer.from(secret)]);
  await writeFile(join(root, "shot.png"), broken);
  await prepare(withFrame(broken).input);
  await assert.rejects(
    prepareIDEFrames(["--report", join(dir, "0.json"), "--out", join(dir, "review")]),
  );
});
