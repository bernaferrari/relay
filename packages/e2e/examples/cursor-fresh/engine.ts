import { execFile, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { defineEngine, resolveExpression, EngineError } from "e2e/engine";

import { projectControls, testText, type Control } from "./projection.ts";

const run = promisify(execFile);

// The packaged app rejects a debugging pipe. Launch its executable with a disposable
// profile, and read only that child's accessibility tree, even with another copy open.
export function freshCursor(live = false, reviewed?: { message: string; reply: string }) {
  let executable: string;
  let profile: string | undefined;
  let child: ChildProcess | undefined;
  async function close() {
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill("SIGTERM");
      const timeout = setTimeout(() => child?.kill("SIGKILL"), 5000);
      try {
        await exited;
      } finally {
        clearTimeout(timeout);
      }
    }
    child = undefined;
    if (profile) await rm(profile, { recursive: true, force: true, maxRetries: 3 });
    profile = undefined;
  }
  const bundleId = "com.todesktop.230313mzl4w4u92";
  async function command(signal: AbortSignal, args: string[] = []) {
    if (!child?.pid || child.exitCode !== null || child.signalCode !== null)
      throw new Error("The test copy of Cursor is not running.");
    try {
      const { stdout } = await run(
        "swift",
        [
          reviewed ? "./driver/controls.swift" : "../cursor-fresh/controls.swift",
          String(child.pid),
          ...args,
        ],
        { signal, timeout: 15000, maxBuffer: 8 * 1024 * 1024 },
      );
      return stdout;
    } catch (error) {
      if ((error as { code?: number }).code === 2)
        throw new EngineError("NODE_STALE", "The app is changing screens.", { retryable: true });
      throw new Error("Could not operate the test window. Check macOS Accessibility permission.");
    }
  }
  async function read(signal: AbortSignal) {
    const nodes: Control[] = JSON.parse(await command(signal));
    if (!nodes.length)
      throw new EngineError("NODE_STALE", "Waiting for the first window.", { retryable: true });
    return { ...projectControls(nodes, bundleId, reviewed), nodes };
  }
  return defineEngine({
    name: "cursor-welcome",
    version: "1.0.0",
    spiVersion: 1,
    platform: "macos",
    async init({ app }) {
      if (!app.appPath) throw new Error("Set appPath to Cursor.app");
      executable = join(app.appPath, "Contents/MacOS/Cursor");
    },
    session: {
      async restart() {
        await close();
        profile = await mkdtemp(join(tmpdir(), "relay-cursor-test-"));
        child = spawn(
          executable,
          [
            "--user-data-dir=" + profile,
            "--new-window",
            "--disable-extensions",
            "--force-renderer-accessibility",
            // Chrome can cover the window for the entire sign-in handoff.
            "--disable-backgrounding-occluded-windows",
            "--disable-renderer-backgrounding",
            "--disable-background-timer-throttling",
          ],
          {
            stdio: "ignore",
            // Keep runner credentials, project secrets and the Relay token out
            // of the app process and any subprocesses it starts.
            env: Object.fromEntries(
              Object.entries(process.env).filter(([key]) =>
                /^(?:HOME|USER|LOGNAME|SHELL|PATH|TMPDIR|LANG|LC_.*|__CF_USER_TEXT_ENCODING)$/.test(
                  key,
                ),
              ),
            ),
          },
        );
        try {
          await once(child, "spawn");
        } catch (error) {
          await close();
          throw error;
        }
      },
    },
    async observe({ signal }) {
      const { root, frame } = await read(signal);
      return { root, viewport: { width: frame.width, height: frame.height } };
    },
    async locate(expression, { signal }) {
      const { root } = await read(signal);
      return resolveExpression(expression, [root]);
    },
    ...(live && {
      actions: ["tap", "fill"] as const,
      async perform(ref, action, { signal }) {
        const { controls, nodes } = await read(signal);
        const node = controls.get(ref.id);
        if (!node?.name)
          throw new EngineError("NODE_STALE", "The control moved.", { retryable: true });
        const [index] = JSON.parse(ref.id);
        const args = [action.kind, String(index), nodes[index]!.role, node.name];
        if (action.kind === "fill") {
          if (
            node.name !== "Prompt" ||
            node.value !== "" ||
            (reviewed ? action.value !== reviewed.message : !testText.test(action.value))
          )
            throw new Error("Expected an empty prompt and test message");
          args.push(action.value);
        }
        await command(signal, args);
      },
    }),
    endAttempt: close,
    dispose: close,
  });
}
