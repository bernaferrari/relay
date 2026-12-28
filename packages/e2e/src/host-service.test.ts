import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { initHost, readHostConfig } from "./host-config.js";
import { writeHostService } from "./host-service.js";

const execute = promisify(execFile);
const script = fileURLToPath(new URL("../scripts/host.ts", import.meta.url));
const baseArgs = [process.execPath, "--import", import.meta.resolve("tsx"), script];

async function setup(t: TestContext) {
  const root = await mkdtemp(join(await realpath(tmpdir()), "relay-&-<test> "));
  const previous = process.env.RELAY_QA_LAB_WORKER;
  delete process.env.RELAY_QA_LAB_WORKER;
  t.after(async () => {
    if (previous === undefined) delete process.env.RELAY_QA_LAB_WORKER;
    else process.env.RELAY_QA_LAB_WORKER = previous;
    await rm(root, { recursive: true, force: true });
  });
  const dir = join(root, "private");
  await initHost({ dir, workers: 1, port: 8790, targets: ["macOS"] });
  const config = join(dir, "server.json");
  const settings = await readHostConfig(config);
  const project = join(root, "Project with $spaces & 'quotes'");
  const artifact = join(root, "Build.app");
  await mkdir(project);
  await mkdir(join(artifact, "Contents"), { recursive: true });
  await writeFile(join(artifact, "Contents", "Info.plist"), "fixture");
  const server = { label: "dev.relay.coordinator", config, out: join(root, "server.plist") };
  const worker = {
    label: "dev.relay.mac-1",
    config: join(dir, "mac-1.json"),
    out: join(root, "worker.plist"),
    worker: {
      project,
      artifact,
      target: "macOS",
      directory: join(root, "new", "receipts"),
      isolation: "workspace" as const,
      trust: "trusted-project" as const,
    },
  };
  return { root, server, worker, settings };
}

async function plist(out: string) {
  assert.equal((await stat(out)).mode & 0o777, 0o600);
  const xml = await readFile(out, "utf8");
  assert.match(xml, /&amp;-&lt;test&gt;/);
  assert.doesNotMatch(xml, /launchctl|\/bin\/(?:sh|zsh)|NODE_OPTIONS|<key>PATH<\/key>/);
  if (process.platform !== "darwin") return { xml };
  await execute("/usr/bin/plutil", ["-lint", out]);
  const data = JSON.parse(
    (await execute("/usr/bin/plutil", ["-convert", "json", "-o", "-", out])).stdout,
  );
  assert.equal(data.RunAtLoad, true);
  assert.equal(data.ThrottleInterval, 60);
  assert.deepEqual(data.KeepAlive, { SuccessfulExit: false });
  assert.equal(data.WorkingDirectory, fileURLToPath(new URL("..", import.meta.url)).slice(0, -1));
  return { xml, data };
}

test("a coordinator review file references only its private configuration and cannot replace anything", async (t) => {
  const { server, root, settings } = await setup(t);
  process.env.RELAY_QA_LAB_WORKER = join(root, "should-never-appear");
  await writeHostService(server);
  const { xml, data } = await plist(server.out);
  for (const credential of [settings.operator, settings.viewer, settings.workers[0]!.token])
    assert.equal(xml.includes(credential), false);
  assert.doesNotMatch(
    xml,
    /EnvironmentVariables|RELAY_QA_LAB_WORKER|should-never-appear|LimitLoadToSessionType/,
  );
  if (data) {
    assert.equal(data.Label, server.label);
    assert.deepEqual(data.ProgramArguments, [...baseArgs, "serve", "--config", server.config]);
  }
  await assert.rejects(writeHostService(server), { code: "EEXIST" });
  assert.equal(await readFile(server.out, "utf8"), xml);
});

test("a reviewed worker command starts directly under Node with a private QA lab path and exits cleanly on drain", async (t) => {
  const { worker, root, settings } = await setup(t);
  const lab = join(root, "SMS & devices.json");
  const labToken = "labToken".repeat(6);
  await writeFile(lab, JSON.stringify({ url: "https://example.invalid", token: labToken }), {
    mode: 0o600,
  });
  process.env.RELAY_QA_LAB_WORKER = lab;
  const calls: string[] = [];
  const server = createServer((req, res) => {
    calls.push(req.url!);
    res
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ state: "draining" }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  await writeFile(
    worker.config,
    JSON.stringify({ url: "http://127.0.0.1:" + address.port, token: settings.workers[0]!.token }),
  );
  await writeHostService(worker);
  const { xml, data } = await plist(worker.out);
  assert.equal(xml.includes(settings.workers[0]!.token), false);
  assert.equal(xml.includes(labToken), false);
  assert.doesNotMatch(xml, /example\.invalid/);
  assert.match(xml, /RELAY_QA_LAB_WORKER/);
  await assert.rejects(stat(worker.worker.directory), { code: "ENOENT" });
  if (!data) return;
  assert.equal(data.Label, worker.label);
  assert.equal(data.LimitLoadToSessionType, "Aqua");
  assert.deepEqual(data.EnvironmentVariables, { RELAY_QA_LAB_WORKER: lab });
  const { project, artifact, directory, target, isolation } = worker.worker;
  assert.deepEqual(data.ProgramArguments, [
    ...baseArgs,
    "work",
    "--config",
    worker.config,
    "--project",
    project,
    "--artifact",
    artifact,
    "--target",
    target,
    "--out",
    directory,
    "--isolation",
    isolation,
    "--trust-project",
    "--watch",
  ]);
  const [program, ...args] = data.ProgramArguments;
  const { stdout } = await execute(program, args, {
    cwd: data.WorkingDirectory,
    env: data.EnvironmentVariables,
    timeout: 20000,
  });
  assert.match(stdout, /"state":"draining"/);
  assert.deepEqual(calls, ["/v1/poll", "/v1/leave"]);
});

test("review copies cannot install a service, leak an invalid lab config or bypass worker safety checks", async (t) => {
  const { server, worker, root } = await setup(t);
  for (const name of ["LaunchAgents", "LaunchDaemons"]) {
    const dir = join(root, name);
    const alias = dir + "-alias";
    await mkdir(dir);
    await symlink(dir, alias);
    await assert.rejects(
      writeHostService({ ...server, out: join(alias, "direct.plist") }),
      /review folder/,
    );
  }
  await assert.rejects(writeHostService({ ...server, label: "dev.relay</string>" }), /label/);
  await assert.rejects(writeHostService({ ...server, config: worker.config }), /worker IDs/);
  await assert.rejects(writeHostService({ ...worker, config: server.config }), /worker file/);
  const spec = worker.worker;
  const attempt = (changes: Record<string, unknown>) =>
    writeHostService({ ...worker, worker: { ...spec, ...changes } });
  await assert.rejects(attempt({ trust: "unsafe" }), /trust-project/);
  await assert.rejects(attempt({ isolation: "unsafe" }), /isolation/);
  await assert.rejects(attempt({ target: "--watch" }), /target/);
  await assert.rejects(attempt({ directory: "\n" }), /control characters/);
  await symlink(spec.project, join(root, "alias"));
  await assert.rejects(attempt({ directory: join(root, "alias", "receipts") }), /outside/);
  process.env.RELAY_QA_LAB_WORKER = worker.config;
  await chmod(worker.config, 0o644);
  await assert.rejects(writeHostService(worker), /0600/);
  await chmod(worker.config, 0o600);
  process.env.RELAY_QA_LAB_WORKER = server.config;
  await assert.rejects(writeHostService(worker), /QA lab worker/);
  await assert.rejects(stat(worker.out), { code: "ENOENT" });
  delete process.env.RELAY_QA_LAB_WORKER;
  await attempt({ isolation: "dedicated" });
  assert.doesNotMatch(await readFile(worker.out, "utf8"), /EnvironmentVariables/);
});

test("a scheduler review fixes the suite and rejects later changes before planning", async (t) => {
  const { root, worker, settings } = await setup(t);
  const suite = join(root, "suite.json");
  await writeFile(suite, JSON.stringify({ version: 1, minimumTests: 800 }));
  const config = join(root, "private", "operator.json");
  const out = join(root, "schedule.plist");
  const { project, artifact } = worker.worker;
  const planner = {
    name: "nightly",
    machines: 5,
    suite,
    project,
    artifact,
    trust: "trusted-project" as const,
  };
  const service = { label: "dev.relay.plan", config, out, planner };
  await assert.rejects(writeHostService({ ...service, worker: worker.worker }), /separate/);
  await writeHostService(service);
  const { xml, data } = await plist(out);
  assert.ok(!xml.includes(settings.operator));
  assert.match(xml, /--suite-digest/);
  assert.doesNotMatch(xml, /RELAY_QA_LAB_WORKER/);
  if (!data) return;
  const [program, ...args] = data.ProgramArguments;
  assert.ok(args.includes("schedule"));
  await writeFile(suite, JSON.stringify({ version: 1, minimumTests: 1 }));
  await assert.rejects(
    execute(program, args, { cwd: data.WorkingDirectory, timeout: 10000 }),
    /reviewed schedule changed/,
  );
});
