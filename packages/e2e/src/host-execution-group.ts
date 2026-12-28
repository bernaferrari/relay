import type { ChildProcess } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

// Only use this for a new, detached POSIX process group started by the
// worker. Never signal a PID read from disk or supplied by the coordinator.
export function watchProcessGroup(child: ChildProcess) {
  const { pid } = child;
  if (!pid || pid <= 1 || process.platform === "win32") return;

  const groupId = -pid;
  function send(signal: NodeJS.Signals | 0) {
    try {
      return process.kill(groupId, signal);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
      throw error;
    }
  }
  async function stopped(within: number) {
    const end = performance.now() + within;
    while (send(0)) {
      if (performance.now() >= end) return false;
      await sleep(50);
    }
    return true;
  }
  async function cleanup(cancelled: boolean) {
    // Give helpers already exiting with the runner a brief chance to finish.
    // A lingering helper after a nominal pass invalidates that pass.
    if (!cancelled && (await stopped(500))) return;
    if (send("SIGINT") && !(await stopped(5000))) {
      if (send("SIGKILL") && !(await stopped(1500)))
        throw Error("Unable to verify that the process group stopped.");
    }
    if (!cancelled)
      return Error("The runner left a background process. Inspect the worker before reuse.");
  }

  let exit: Promise<Error | undefined> | undefined;
  function finish(cancelled: boolean) {
    exit ??= cleanup(cancelled).catch(() => {
      child.kill("SIGKILL");
      return Error("Could not verify that the worker process group stopped.");
    });
    return exit;
  }
  // A grandchild may inherit stdio and keep the close event pending even
  // after its parent exits. Start cleanup at exit, then await it on close.
  child.once("exit", () => void finish(false));
  return { cancel: () => void finish(true), settled: () => finish(false) };
}
