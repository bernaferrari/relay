import type { ChildProcess } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

export class UnconfirmedWorkerExit extends Error {
  constructor(cause?: unknown) {
    super(
      "Could not verify that the worker process group stopped. Inspect the desktop before clearing the lock.",
      { cause },
    );
  }
}

// Only use this for a new, detached POSIX process group started by the
// worker. Never signal a PID read from disk or supplied by the coordinator.
export function watchProcessGroup(child: ChildProcess) {
  const { pid } = child;
  if (!pid || pid <= 1 || process.platform === "win32") return;

  const groupId = -pid;
  function groupPresent(signal: NodeJS.Signals | 0) {
    try {
      return process.kill(groupId, signal);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ESRCH") return false;
      // A group can still be visible while the last child is being reaped.
      // Permission denial never establishes that it exited. Keep polling
      // until the OS actually reports the group gone, within the same bound.
      if (code === "EPERM") return true;
      throw error;
    }
  }
  async function stopped(within: number) {
    const end = performance.now() + within;
    while (groupPresent(0)) {
      if (performance.now() >= end) return false;
      await sleep(50);
    }
    return true;
  }
  async function cleanup(cancelled: boolean) {
    // Give helpers already exiting with the runner a brief chance to finish.
    // A lingering helper after a nominal pass invalidates that pass.
    if (!cancelled && (await stopped(500))) return;
    if (groupPresent("SIGINT") && !(await stopped(5000))) {
      if (groupPresent("SIGKILL") && !(await stopped(3000)))
        throw Error("Unable to verify that the process group stopped.");
    }
    if (!cancelled)
      return Error("The runner left a background process. Inspect the worker before reuse.");
  }

  let exit: Promise<Error | undefined> | undefined;
  function finish(cancelled: boolean) {
    exit ??= cleanup(cancelled).catch((cause) => {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill("SIGKILL");
        } catch {
          /* Keep both locks even when signalling is denied. */
        }
      }
      return new UnconfirmedWorkerExit(cause);
    });
    return exit;
  }
  // A grandchild may inherit stdio and keep the close event pending even
  // after its parent exits. Start cleanup at exit, then await it on close.
  child.once("exit", () => void finish(false));
  return { cancel: () => void finish(true), settled: () => finish(false) };
}
