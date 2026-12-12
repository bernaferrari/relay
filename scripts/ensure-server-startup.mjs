import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { readProcessRows } from "./ensure-server-bootstrap.mjs";

// Only inspect messages written by this launch. Never copy arbitrary server
// output into the terminal, which can contain workspace data or credentials.
export function startupHint(logFile, startOffset) {
  let fd;
  try {
    fd = openSync(logFile, "r");
    const size = fstatSync(fd).size;
    const start = Math.max(startOffset, size - 8192);
    if (start >= size) return;
    const tail = Buffer.alloc(size - start);
    readSync(fd, tail, 0, tail.length, start);
    const text = tail.toString();
    if (/ERR_(?:MODULE_NOT_FOUND|PACKAGE_PATH_NOT_EXPORTED)|Cannot find module/u.test(text))
      return "A dependency is missing. Run pnpm run agent-device:install, pnpm run agent-device:build and pnpm install --frozen-lockfile in the Relay folder.";
    if (/EADDRINUSE/u.test(text))
      return "The service port is in use. Check which process owns it before retrying.";
    if (/ENOSPC/u.test(text))
      return "Check available disk space and the system file watcher limit.";
    if (/EACCES|EPERM/u.test(text))
      return "Check file permissions in the checkout and its .relay directory.";
    if (/state lease|already owns|already in use/iu.test(text))
      return "Check whether another Relay service is already using this workspace.";
  } catch {
    // The original startup failure is more useful than a missing log.
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// A detached tsx watcher can outlive a failed server. Stop only the exact
// ChildProcess we started, letting tsx forward SIGTERM to its own child.
async function stopWatcher(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  const closed = new Promise((resolve) => child.once("exit", resolve));
  if (!child.kill("SIGTERM")) return;
  // tsx allows its child five seconds to close before forcing it to stop.
  await Promise.race([closed, sleep(7_000, undefined, { ref: false })]);
  if (child.exitCode === null && child.signalCode === null && child.kill("SIGKILL")) await closed;
}

export async function startWatchedServer({
  child,
  probe,
  onReady = () => {},
  logFile,
  logOffset,
  port,
  progress = (message) => process.stderr.write(message + "\n"),
  timeoutMs = 120_000,
  now = Date.now,
  delay = sleep,
  processRows = readProcessRows,
  signals = process,
}) {
  const start = now();
  let failure;
  const onError = (error) => {
    failure = error.message;
  };
  const cancel = () => {
    failure = "Startup cancelled.";
  };
  child.on("error", onError);
  signals.on("SIGINT", cancel);
  signals.on("SIGTERM", cancel);
  let nextProgress = 10_000;
  let nextCheck = 2_000;
  let missingSince;
  let observedServer = false;
  try {
    while (!failure && now() - start < timeoutMs) {
      if (child.exitCode !== null || child.signalCode !== null) {
        failure = `The Relay watcher exited before startup (${child.signalCode ?? child.exitCode}).`;
        break;
      }
      const ready = await probe();
      if (ready && !failure && child.exitCode === null && child.signalCode === null) {
        onReady();
        child.unref();
        return ready;
      }
      const elapsed = now() - start;
      if (elapsed >= nextCheck) {
        nextCheck = elapsed + 2_000;
        const rows = processRows();
        if (rows.some((row) => row.ppid === child.pid)) {
          observedServer = true;
          missingSince = undefined;
        } else if (
          rows.some((row) => row.pid === child.pid) &&
          (observedServer || startupHint(logFile, logOffset))
        ) {
          // Allow short gaps while tsx restarts after a source change.
          missingSince ??= elapsed;
          if (elapsed - missingSince >= 2_000) {
            failure = "The Relay service exited before it was ready.";
            break;
          }
        }
      }
      if (elapsed >= nextProgress) {
        progress(
          `Still starting Relay on port ${port} (${Math.floor(elapsed / 1000)}s). Follow progress in ${logFile}`,
        );
        nextProgress = elapsed + 20_000;
      }
      await delay(250);
    }
    throw new Error(failure ?? `Relay did not become ready within ${timeoutMs / 1000}s.`);
  } catch (error) {
    await stopWatcher(child);
    const hint =
      startupHint(logFile, logOffset) ??
      "Check the latest log entries and run pnpm doctor -- --web before retrying.";
    const message = `${error.message} ${hint}`;
    throw Object.assign(new Error(message, { cause: error }), {
      detail: { status: "failed", stage: "server-startup", port, message, logFile },
    });
  } finally {
    signals.off("SIGINT", cancel);
    signals.off("SIGTERM", cancel);
    child.off("error", onError);
  }
}
