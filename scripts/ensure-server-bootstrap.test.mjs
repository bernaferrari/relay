import { EventEmitter } from "node:events";
import { spawn } from "node:child_process";
import { startWatchedServer, startupHint } from "./ensure-server-startup.mjs";

import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  acquireEnsureServerBootstrapLock,
  authorizeRelayShutdown,
  EnsureServerBootstrapLockedError,
  freeAuthorizedRelayProcesses,
  isExactRelayWatcher,
  isRelayServerProcess,
  relayWatcherArguments,
  withEnsureServerBootstrapLock,
} from "./ensure-server-bootstrap.mjs";

const root = "/workspace/relay";
const tsx = `${root}/node_modules/tsx/dist/cli.mjs`;
const port = 8787;
const nodeExecutable = "/runtime/node";
const watcherCommand = [nodeExecutable, ...relayWatcherArguments({ tsx, port })].join(" ");

function identity(
  pid,
  ppid,
  command,
  cwd = `${root}/packages/server`,
  startedAt = "Wed Aug 26 10:00:00 2026",
) {
  return { pid, ppid, command, cwd, startedAt };
}

test("bootstrap lock serializes the entire async operation and has no stale owner after release", async () => {
  const directory = await mkdtemp(join(tmpdir(), "relay-bootstrap-lock-"));
  const path = join(directory, "bootstrap.sqlite");
  let releaseOperation;
  try {
    const first = withEnsureServerBootstrapLock({
      path,
      operation: () =>
        new Promise((resolveOperation) => {
          releaseOperation = resolveOperation;
        }),
    });
    await new Promise((resolveTick) => setImmediate(resolveTick));
    assert.throws(
      () => acquireEnsureServerBootstrapLock({ path }),
      (error) => error instanceof EnsureServerBootstrapLockedError,
    );
    releaseOperation("healthy");
    assert.equal(await first, "healthy");
    const afterCrashSafeRelease = acquireEnsureServerBootstrapLock({ path });
    afterCrashSafeRelease.release();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("valid Relay authorization ignores stale pid-file values and loose unrelated watchers", async () => {
  const relay = identity(200, 100, `${nodeExecutable} src/index.ts --port ${port}`);
  const watcher = identity(100, 1, watcherCommand);
  const looseUnrelatedWatcher = identity(
    300,
    1,
    `${nodeExecutable} ${tsx} watch src/other.ts --port ${port}`,
    "/workspace/unrelated",
  );
  const stalePidFileProcess = identity(400, 1, `${nodeExecutable} unrelated-service`);
  const processes = new Map(
    [relay, watcher, looseUnrelatedWatcher, stalePidFileProcess].map((value) => [value.pid, value]),
  );
  const rows = [...processes.values()];
  const authorization = authorizeRelayShutdown({
    root,
    tsx,
    port,
    portProbe: { known: true, pids: ["200"] },
    relayHealth: { ok: true, product: "relay", pid: 200 },
    leasePreparation: { allowed: true, mode: "replace-known-local-relay" },
    processRows: rows,
    observe: (pid) => processes.get(pid),
    nodeExecutable,
  });
  assert.deepEqual(
    authorization.map((entry) => [entry.role, entry.identity.pid]),
    [
      ["relay-listener", 200],
      ["repo-watcher", 100],
    ],
  );

  const signals = [];
  await freeAuthorizedRelayProcesses({
    authorization,
    readPortProbe: () => ({ known: true, pids: processes.has(200) ? ["200"] : [] }),
    observe: (pid) => processes.get(pid),
    kill(pid, signal) {
      signals.push([pid, signal]);
      processes.delete(pid);
    },
  });
  assert.deepEqual(signals, [
    [100, "SIGTERM"],
    [200, "SIGTERM"],
  ]);
  assert.equal(processes.has(300), true);
  assert.equal(processes.has(400), true);
});

test("a reused health PID is rejected unless its command and workspace identity are Relay", () => {
  const reused = identity(
    200,
    1,
    `${nodeExecutable} unrelated-service --port ${port}`,
    "/workspace/other",
  );
  assert.equal(isRelayServerProcess(reused, { root, port }), false);
  assert.throws(
    () =>
      authorizeRelayShutdown({
        root,
        tsx,
        port,
        portProbe: { known: true, pids: ["200"] },
        relayHealth: { ok: true, product: "relay", pid: 200 },
        leasePreparation: { allowed: true, mode: "replace-known-local-relay" },
        observe: () => reused,
        nodeExecutable,
      }),
    /changed during preflight/u,
  );
});

test("genuine repo-local stray watchers require the exact command and cwd", () => {
  const exact = identity(100, 1, watcherCommand);
  assert.equal(isExactRelayWatcher(exact, { root, tsx, port, nodeExecutable }), true);
  assert.equal(
    isExactRelayWatcher(
      { ...exact, cwd: "/workspace/other/packages/server" },
      { root, tsx, port, nodeExecutable },
    ),
    false,
  );
  assert.equal(
    isExactRelayWatcher(
      { ...exact, command: `${watcherCommand} --extra` },
      { root, tsx, port, nodeExecutable },
    ),
    false,
  );

  const authorization = authorizeRelayShutdown({
    root,
    tsx,
    port,
    portProbe: { known: true, pids: [] },
    relayHealth: null,
    leasePreparation: { allowed: true, mode: "empty-state" },
    processRows: [exact],
    observe: () => exact,
    nodeExecutable,
  });
  assert.deepEqual(
    authorization.map((entry) => entry.identity.pid),
    [100],
  );
});

test("watcher excludes tests and fixtures while accepting the previous authorized shape", () => {
  assert.ok(relayWatcherArguments({ tsx, port }).includes("../core/src/**/*.test.*"));
  assert.ok(relayWatcherArguments({ tsx, port }).includes("../core/src/**/fixtures/**"));
  const legacy = [
    nodeExecutable,
    tsx,
    "watch",
    "--clear-screen=false",
    "--include",
    "../core/src",
    "--include",
    "../protocol/src",
    "src/index.ts",
    "--port",
    String(port),
  ].join(" ");
  assert.equal(
    isExactRelayWatcher(identity(101, 1, legacy), { root, tsx, port, nodeExecutable }),
    true,
  );
  assert.equal(
    isExactRelayWatcher(identity(102, 1, `${legacy} --exclude ../core/src/**/*.test.*`), {
      root,
      tsx,
      port,
      nodeExecutable,
    }),
    false,
  );
});

test("a listener that appears after preflight is never signalled", async () => {
  const relay = identity(200, 100, `${nodeExecutable} server-child`);
  const authorization = Object.freeze([
    Object.freeze({ role: "relay-listener", identity: Object.freeze(relay) }),
  ]);
  const signals = [];
  await assert.rejects(
    freeAuthorizedRelayProcesses({
      authorization,
      readPortProbe: () => ({ known: true, pids: ["999"] }),
      observe: () => relay,
      kill: (...args) => signals.push(args),
    }),
    /changed after preflight/u,
  );
  assert.deepEqual(signals, []);
});

test("identity is revalidated immediately before every signal", async () => {
  const expected = identity(200, 100, `${nodeExecutable} server-child`);
  const reused = {
    ...expected,
    startedAt: "Wed Aug 26 10:00:01 2026",
    command: `${nodeExecutable} unrelated`,
  };
  const authorization = Object.freeze([
    Object.freeze({ role: "relay-listener", identity: Object.freeze(expected) }),
  ]);
  const signals = [];
  await freeAuthorizedRelayProcesses({
    authorization,
    readPortProbe: () => ({ known: true, pids: [] }),
    observe: () => reused,
    kill: (...args) => signals.push(args),
  });
  assert.deepEqual(signals, []);
});

test("replacement owns exact dormant watchers across Node installations", () => {
  const relay = identity(200, 100, `${nodeExecutable} src/index.ts --port ${port}`);
  const current = identity(100, 1, watcherCommand);
  const legacyArgs = `${tsx} watch --clear-screen=false --include ../core/src --include ../protocol/src src/index.ts --port ${port}`;
  const vite = identity(
    101,
    1,
    `/home/user/.local/share/vite-plus/js_runtime/node/24.20.0/bin/node ${legacyArgs}`,
  );
  const hermes = identity(102, 1, `/home/user/.hermes/node/bin/node ${legacyArgs}`);
  const nonNode = identity(103, 1, `/usr/bin/python ${legacyArgs}`);
  const rows = [relay, current, vite, hermes, nonNode];
  const authorization = authorizeRelayShutdown({
    root,
    tsx,
    port,
    nodeExecutable,
    portProbe: { known: true, pids: ["200"] },
    relayHealth: { ok: true, product: "relay", pid: 200 },
    leasePreparation: { allowed: true, mode: "replace-known-local-relay" },
    processRows: rows,
    observe: (pid) => rows.find((row) => row.pid === pid),
  });
  assert.deepEqual(
    authorization.map((entry) => entry.identity.pid),
    [200, 100, 101, 102],
  );
});

function startupFixture() {
  const signals = new EventEmitter();
  const messages = [];
  const stopped = [];
  let elapsed = 0;
  const child = Object.assign(new EventEmitter(), {
    pid: 321,
    exitCode: null,
    signalCode: null,
    detached: false,
    unref() {
      this.detached = true;
    },
    kill(signal) {
      stopped.push(signal);
      this.signalCode = signal;
      this.emit("exit", null, signal);
      return true;
    },
  });
  const options = {
    child,
    port,
    signals,
    now: () => elapsed,
    delay: async (ms) => {
      elapsed += ms;
    },
    probe: async () => null,
    processRows: () => [],
    progress: (message) => messages.push(message),
    logFile: "/absent/relay-server.log",
    logOffset: 0,
  };
  return { child, options, stopped, messages };
}

test("a cold server taking longer than 20 seconds stays attached through verified readiness", async () => {
  const { options, child, messages, stopped } = startupFixture();
  const result = await startWatchedServer({
    ...options,
    probe: async () => {
      assert.equal(child.detached, false);
      return options.now() >= 43_000 ? { pid: 123 } : null;
    },
  });
  assert.equal(result.pid, 123);
  assert.equal(child.detached, true);
  assert.equal(messages.length, 2);
  assert.match(messages[0], /10s.*server.log/u);
  assert.deepEqual(stopped, []);
  assert.equal(options.signals.listenerCount("SIGINT"), 0);
});

test("a crashed server inside a live watcher is detected, without treating missing ps data as proof", async () => {
  const { options, child, stopped } = startupFixture();
  await assert.rejects(
    startWatchedServer({
      ...options,
      processRows: () => {
        if (options.now() < 4000) return [{ pid: child.pid }, { ppid: child.pid }];
        if (options.now() < 8000) return [];
        return [{ pid: child.pid }];
      },
    }),
    /service exited before it was ready/u,
  );
  assert.equal(options.now(), 10_000);
  assert.deepEqual(stopped, ["SIGTERM"]);
});

test("early watcher exit is reported immediately without signalling an exited process", async () => {
  const { options, child, stopped } = startupFixture();
  child.exitCode = 1;
  await assert.rejects(startWatchedServer(options), /watcher exited before startup \(1\)/u);
  assert.equal(options.now(), 0);
  assert.deepEqual(stopped, []);
});

test("startup cancellation wins over concurrent successful health and stops only its own watcher", async () => {
  const { options, stopped } = startupFixture();
  await assert.rejects(
    startWatchedServer({
      ...options,
      probe: async () => {
        options.signals.emit("SIGINT");
        return { pid: 123 };
      },
    }),
    /cancelled/u,
  );
  assert.deepEqual(stopped, ["SIGTERM"]);
});

test("failed launch hints use only this invocation's log and never echo arbitrary text", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "relay-bootstrap-log-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const log = join(dir, "server.log");
  const previous = "EADDRINUSE\n";
  await writeFile(log, previous + "Cannot find module /private/missing");
  const hint = startupHint(log, previous.length);
  assert.match(hint, /agent-device:build/u);
  assert.doesNotMatch(hint, /private|port is in use/u);
});

test("timing out reaps a real detached child before reporting the failure", async () => {
  const { options } = startupFixture();
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 5000)"], {
    detached: true,
    stdio: "ignore",
  });
  try {
    await assert.rejects(startWatchedServer({ ...options, child, timeoutMs: 1000 }), (error) => {
      assert.match(error.detail.message, /within 1s.*doctor/u);
      assert.equal(error.detail.logFile, options.logFile);
      return true;
    });
    assert.equal(child.signalCode, "SIGTERM");
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
});
