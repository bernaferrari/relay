import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { agentConfig, prepareProfile, supervise } from "./host-agent.js";
import type { HostCall, HostRequest } from "./host-http.js";
import { isHostId } from "./host-model.js";

function settings(root = "/opt/relay") {
  return {
    initial: "stable",
    credential: join(root, "private", "worker.json"),
    trust: "trusted-project",
    profiles: ["stable", "preview"].map((id) => ({
      id,
      checkout: join(root, id),
      target: "macOS",
      project: join(root, "project"),
      directory: join(root, "receipts", id),
      artifact: join(root, id + ".app"),
      isolation: "workspace" as const,
    })),
  };
}

test("agent configuration requires local trust, named profiles and absolute paths", () => {
  const config = settings();
  const valid = agentConfig(config);
  assert.deepEqual([...valid.profiles.keys()], ["stable", "preview"]);
  assert.equal(valid.profiles.get(valid.initial)?.artifact, config.profiles[0]!.artifact);
  for (const change of [
    { initial: "unknown" },
    { trust: "unknown" },
    { credential: "relative" },
    { profiles: [] },
    { profiles: [...config.profiles, config.profiles[0]] },
    { profiles: Array.from({ length: 33 }, (_, i) => ({ ...config.profiles[0], id: "v" + i })) },
  ])
    assert.throws(() => agentConfig({ ...config, ...change }));
  for (const change of [
    { id: "not a name" },
    { target: "../command" },
    { isolation: "none" },
    { directory: "/tmp/invalid\0path" },
    ...["checkout", "project", "directory", "artifact"].map((key) => ({ [key]: "relative" })),
  ])
    assert.throws(() =>
      agentConfig({ ...config, profiles: [{ ...config.profiles[0], ...change }] }),
    );
});

test("preflight runs only the local worker entry point with approved arguments and a clean environment", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "relay-profile-")));
  t.after(() => rm(root, { force: true, recursive: true }));
  const config = agentConfig(settings(root));
  const profile = config.profiles.get(config.initial)!;
  const { checkout, artifact, project, directory } = profile;
  const script = join(checkout, "packages/e2e/scripts/host.ts");
  await mkdir(join(checkout, "packages/e2e/scripts"), { recursive: true });
  await mkdir(join(root, "receipts"));
  await mkdir(project);
  await symlink(
    join(import.meta.dirname, "../node_modules"),
    join(checkout, "node_modules"),
    "dir",
  );
  await writeFile(join(checkout, "package.json"), '{"type":"module"}');
  const stub = join(root, "fixture.ts");
  await writeFile(
    stub,
    `
    import { writeFileSync } from "node:fs";
    const args = process.argv.slice(2);
    writeFileSync(args[args.indexOf("--out")+1], JSON.stringify({
      args, cwd: process.cwd(), telemetry: process.env.E2E_TELEMETRY_DISABLED,
      inherited: process.env.RELAY_AGENT_TEST_ONLY
    }));
  `,
  );
  await mkdir(artifact);
  await symlink(stub, script);
  await assert.rejects(prepareProfile(profile, config.credential));
  await rm(script);
  await writeFile(script, await readFile(stub));
  await assert.rejects(prepareProfile({ ...profile, artifact: "/dev/null" }, config.credential));
  await assert.rejects(prepareProfile({ ...profile, project: script }, config.credential));
  await assert.rejects(
    prepareProfile({ ...profile, artifact: join(root, "missing") }, config.credential),
  );
  const launch = await prepareProfile(profile, config.credential);
  const prior = process.env.RELAY_AGENT_TEST_ONLY;
  try {
    process.env.RELAY_AGENT_TEST_ONLY = "must-not-be-inherited";
    const child = launch();
    assert.equal(await child.exited, 0);
  } finally {
    if (prior === undefined) delete process.env.RELAY_AGENT_TEST_ONLY;
    else process.env.RELAY_AGENT_TEST_ONLY = prior;
  }
  assert.deepEqual(JSON.parse(await readFile(directory, "utf8")), {
    args: [
      "work",
      "--config",
      config.credential,
      "--target",
      profile.target,
      "--project",
      project,
      "--artifact",
      artifact,
      "--out",
      directory,
      "--isolation",
      "workspace",
      "--trust-project",
      "--watch",
    ],
    cwd: checkout,
    telemetry: "1",
  });
});

type Beat = Extract<HostRequest, { action: "agent" }>;
type Step = {
  desired?: string;
  paused?: boolean;
  held?: boolean;
  busy?: boolean;
  exit?: number;
  disconnect?: boolean;
};

// Drive one response per heartbeat. Record all observations outside the
// supervisor's retry loop so an assertion failure cannot turn into a retry.
async function exercise(steps: Step[], failure?: "prepare" | "start") {
  const config = agentConfig(settings());
  const abort = new AbortController();
  const beats: Beat[] = [];
  const events: string[] = [];
  const failures: string[] = [];
  let exit: ((code: number) => void) | undefined;
  const prepare: typeof prepareProfile = async (profile, credential) => {
    if (config.profiles.get(profile.id) !== profile || config.credential !== credential)
      failures.push("Unexpected profile or credential.");
    events.push("prepare " + profile.id);
    if (failure === "prepare") {
      failure = undefined;
      throw Error("Local diagnostic with private content.");
    }
    return () => {
      if (exit) failures.push("Overlapping workers.");
      events.push("start " + profile.id);
      if (failure === "start") throw Error("Launch failure with private content.");
      const exited = new Promise<number>((resolve) => {
        exit = resolve;
      });
      return {
        exited,
        stop: () => {
          events.push("stop " + profile.id);
          exit?.(0);
          exit = undefined;
          return true;
        },
      };
    };
  };
  const call: HostCall = async <T>(request: HostRequest) => {
    if (request.action !== "agent") failures.push("Unexpected request.");
    const step = steps[beats.length];
    if (!step) {
      abort.abort();
      throw Error("Test complete.");
    }
    beats.push(request as Beat);
    events.push("beat " + beats.length);
    const { exit: code, disconnect, ...state } = step;
    if (code !== undefined) {
      if (!exit) failures.push("No worker to finish.");
      exit?.(code);
      exit = undefined;
    }
    if (disconnect) throw Error("Temporary disconnect.");
    return { desired: "stable", paused: false, held: false, busy: false, ...state } as T;
  };
  await supervise(config, call, abort.signal, prepare, 1);
  assert.deepEqual(failures, []);
  assert.equal(beats.length, steps.length);
  assert.ok(isHostId(beats[0]!.session));
  for (const beat of beats) {
    assert.equal(beat.session, beats[0]!.session);
    assert.deepEqual(beat.profiles, ["stable", "preview"]);
    assert.doesNotMatch(JSON.stringify(beat), /private|\/opt\/relay/);
  }
  return { events, beats };
}

test("an active worker drains before the agent switches profile and abort stops its successor", async () => {
  const { events, beats } = await exercise([
    {},
    { desired: "preview", busy: true },
    { desired: "preview", paused: true, exit: 0 },
    { desired: "preview", paused: true },
    { desired: "preview" },
    { desired: "preview" },
  ]);
  assert.deepEqual(events, [
    "prepare stable",
    "beat 1",
    "start stable",
    "beat 2",
    "beat 3",
    "prepare preview",
    "beat 4",
    "beat 5",
    "start preview",
    "beat 6",
    "stop preview",
  ]);
  assert.deepEqual(
    beats.map((b) => b.current),
    ["stable", "stable", "stable", "preview", "preview", "preview"],
  );
});

test("the agent fails closed on transport errors, invalid instructions, unapproved profiles and holds", async () => {
  const { events, beats } = await exercise([
    { disconnect: true },
    { desired: "../remote" },
    { desired: "unlisted" },
    { desired: "stable" },
    { busy: true },
    { held: true },
    { paused: true },
    {},
  ]);
  assert.equal(beats[3]?.issue, "profile");
  assert.equal(beats[3]?.current, undefined);
  assert.deepEqual(events, [
    "prepare stable",
    "beat 1",
    "beat 2",
    "beat 3",
    "beat 4",
    "prepare stable",
    "beat 5",
    "beat 6",
    "beat 7",
    "beat 8",
    "start stable",
    "stop stable",
  ]);
});

test("local preflight recovers, a worker failure reports a safe issue and rapid restarts are suppressed", async () => {
  const { events, beats } = await exercise([{}, {}, { exit: 2 }, {}, {}, {}], "prepare");
  assert.equal(beats[0]?.issue, "preflight");
  assert.equal(beats[0]?.current, undefined);
  assert.equal(beats[1]?.issue, undefined);
  assert.equal(beats[3]?.issue, "start");
  assert.deepEqual(
    events.filter((v) => v.startsWith("start")),
    ["start stable"],
  );
});

test("a launch exception stays local and the supervisor keeps reporting", async () => {
  const { events, beats } = await exercise([{}, {}, {}], "start");
  assert.deepEqual(
    beats.map((b) => b.issue),
    [undefined, "start", "start"],
  );
  assert.deepEqual(events, ["prepare stable", "beat 1", "start stable", "beat 2", "beat 3"]);
});
