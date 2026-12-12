#!/usr/bin/env node
/**
 * Start one fresh watched Relay HTTP server.
 *
 * The complete bootstrap is serialized through health readiness. Process
 * shutdown is limited to immutable identities authorized by preflight; stale
 * pid files and command substrings never grant signal permission.
 */
import { execFileSync, spawn } from "node:child_process";
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  authorizeRelayShutdown,
  freeAuthorizedRelayProcesses,
  isProcessAncestor,
  readProcessRows,
  relayWatcherArguments,
  withEnsureServerBootstrapLock,
} from "./ensure-server-bootstrap.mjs";
import {
  prepareDefaultRelayStateDirectory,
  prepareLeaseForFreshServer,
} from "./ensure-server-lease-recovery.mjs";
import { startWatchedServer } from "./ensure-server-startup.mjs";
import { resolveBrowserOrigins } from "./relay-browser-origins.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const port = Number(process.env.RELAY_PORT || 8787);
const healthUrl = `http://127.0.0.1:${port}/health`;
const stateDir = join(root, ".relay");
const pidFile = join(stateDir, "server.pid");
const logFile = join(stateDir, "server.log");
const lockFile = join(stateDir, "ensure-server-bootstrap.sqlite");
const reuse = process.argv.includes("--reuse");

async function readHealth() {
  try {
    const response = await fetch(healthUrl, { signal: AbortSignal.timeout(800) });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

function portListeners() {
  try {
    const out = execFileSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], {
      encoding: "utf8",
    });
    return {
      known: true,
      pids: [
        ...new Set(
          out
            .split("\n")
            .map((line) => line.trim())
            .filter(Boolean),
        ),
      ],
    };
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "status" in error &&
      error.status === 1 &&
      "stderr" in error &&
      typeof error.stderr === "string" &&
      error.stderr.trim() === ""
    ) {
      return { known: true, pids: [] };
    }
    return { known: false, pids: [] };
  }
}

function resolveTsx() {
  const candidates = [
    join(root, "node_modules/tsx/dist/cli.mjs"),
    join(root, "packages/server/node_modules/tsx/dist/cli.mjs"),
  ];
  return candidates.find((path) => existsSync(path)) ?? candidates[0];
}

async function waitForHealth(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const health = await readHealth();
    if (health?.ok && health.product === "relay") return health;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 200));
  }
  return null;
}

function healthMatchesListener(health, probe) {
  return (
    health?.ok === true &&
    health.product === "relay" &&
    Number.isSafeInteger(Number(health.pid)) &&
    probe.known === true &&
    probe.pids.includes(String(health.pid))
  );
}

async function bootstrap() {
  const browserOrigins = resolveBrowserOrigins(stateDir, process.env.RELAY_ALLOWED_BROWSER_ORIGINS);
  const serverEnvironment = { ...process.env };
  if (browserOrigins.length) {
    serverEnvironment.RELAY_ALLOWED_BROWSER_ORIGINS = browserOrigins.join(",");
  }
  const tsx = resolveTsx();
  const stateDirectoryPreparation = prepareDefaultRelayStateDirectory({
    configuredStateDirectory: process.env.RELAY_STATE_DIR,
  });
  if (!stateDirectoryPreparation.allowed) {
    const refusal = {
      status: "refused",
      stage: "relay-state-directory",
      reason: stateDirectoryPreparation.reason,
      port,
      message:
        "ensure:serve only manages the repository-local Relay state directory; refusing process control for a custom RELAY_STATE_DIR.",
    };
    throw Object.assign(new Error(refusal.message), { detail: refusal });
  }
  if (reuse) {
    const current = await readHealth();
    const probe = portListeners();
    if (healthMatchesListener(current, probe)) {
      return {
        status: "already-running",
        pid: current.pid,
        uptimeMs: current.uptimeMs ?? null,
        port,
      };
    }
  }

  const portProbe = portListeners();
  const currentHealth =
    portProbe.known && !portProbe.pids.length ? null : await waitForHealth(2_000);
  const leasePreparation = prepareLeaseForFreshServer({
    root,
    tsx,
    portProbe,
    currentHost: hostname(),
    relayHealth: currentHealth,
  });
  if (!leasePreparation.allowed) {
    const refusal = {
      status: "refused",
      stage: "relay-state-lease-recovery",
      recovery: leasePreparation.recovery,
      port,
      message: "Refusing to start or stop processes because Relay ownership is uncertain.",
    };
    throw Object.assign(new Error(refusal.message), { detail: refusal });
  }
  if (leasePreparation.recovery.status === "recovered") {
    const migration =
      leasePreparation.recovery.reason === "legacy-ip-host-recovered"
        ? "an abandoned lease from an older IP-based machine identity"
        : "an abandoned lease from this Mac's previous local hostname";
    process.stderr.write(
      `Relay recovered ${migration}; the local service can start safely.\n${JSON.stringify({
        status: "recovered",
        stage: "relay-state-lease-recovery",
        recovery: leasePreparation.recovery,
      })}\n`,
    );
  }

  const authorization = authorizeRelayShutdown({
    root,
    tsx,
    port,
    portProbe,
    relayHealth: currentHealth,
    leasePreparation,
  });
  await freeAuthorizedRelayProcesses({ authorization, readPortProbe: portListeners });
  const emptyProbe = portListeners();
  if (!emptyProbe.known || emptyProbe.pids.length > 0) {
    throw new Error("Relay port changed before startup; refusing to spawn another server");
  }

  process.stderr.write("Preparing the Relay service…\n");
  // The imported reporter is a compiled workspace package on a source checkout.
  execFileSync(
    process.execPath,
    [
      join(root, "packages/e2e/node_modules/typescript/bin/tsc"),
      "-p",
      join(root, "packages/e2e/tsconfig.json"),
    ],
    { cwd: root, stdio: "inherit" },
  );
  process.stderr.write(
    `Starting Relay on port ${port}. The first launch can take up to two minutes.\n`,
  );
  const logFd = openSync(logFile, "a");
  const logOffset = fstatSync(logFd).size;
  const child = spawn(process.execPath, relayWatcherArguments({ tsx, port }), {
    cwd: join(root, "packages/server"),
    detached: true,
    stdio: ["ignore", logFd, logFd],
    env: serverEnvironment,
  });
  closeSync(logFd);
  const started = await startWatchedServer({
    child,
    port,
    logFile,
    logOffset,
    onReady: () => writeFileSync(pidFile, `${child.pid}\n`),
    probe: async () => {
      const health = await readHealth();
      if (!health?.ok || health.product !== "relay") return null;
      return healthMatchesListener(health, portListeners()) &&
        isProcessAncestor(child.pid, Number(health.pid), readProcessRows())
        ? health
        : null;
    },
  });
  return { status: "started", pid: started.pid, port, logFile };
}

mkdirSync(stateDir, { recursive: true });
try {
  const result = await withEnsureServerBootstrapLock({ path: lockFile, operation: bootstrap });
  process.stdout.write(`${JSON.stringify(result)}\n`);
} catch (error) {
  process.stderr.write(
    `${JSON.stringify(
      error && typeof error === "object" && "detail" in error
        ? error.detail
        : {
            status: "refused",
            stage: "server-bootstrap",
            port,
            message: String(error?.message ?? error),
          },
    )}\n`,
  );
  process.exitCode = 1;
}
