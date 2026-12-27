import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { defineEngine, EngineError, resolveExpression } from "e2e/engine";

import { projectControls, testText } from "../cursor-fresh/projection.ts";
export { projectControls, testText, type Control } from "../cursor-fresh/projection.ts";

const run = promisify(execFile);

export function cursorEngine(interactive = false) {
  let binary: string;
  let bundleId: string;
  async function call(command: string, signal: AbortSignal, args: string[] = []) {
    try {
      const { stdout } = await run(
        binary,
        [command, "--surface", "app", "--bundle-id", bundleId, ...args],
        { signal, timeout: 15_000, maxBuffer: 8 * 1024 * 1024 },
      );
      const result = JSON.parse(stdout);
      if (!result.ok) throw new Error();
      return result.data;
    } catch {
      throw new Error(
        `Cursor ${command} failed. Check the running app and Accessibility permission.`,
      );
    }
  }
  async function read(signal: AbortSignal) {
    const data = await call("snapshot", signal);
    return projectControls(data.nodes, bundleId);
  }
  return defineEngine({
    name: "cursor-ax",
    version: "1.0.0",
    spiVersion: 1,
    platform: "macos",
    async init(info) {
      if (!info.app.bundleId) throw new Error("Cursor needs an app bundle ID.");
      bundleId = info.app.bundleId;
      const args = [
        "build",
        "--package-path",
        resolve("../../../../vendor/agent-device/packages/platform-macos/macos-helper"),
        "--scratch-path",
        resolve("../cursor/.relay/swift"),
        "-c",
        "release",
      ];
      await run("swift", args, { signal: info.signal, timeout: 90_000 });
      const { stdout } = await run("swift", [...args, "--show-bin-path"]);
      binary = resolve(stdout.trim(), "agent-device-macos-helper");
      if (interactive) {
        await read(info.signal);
        await run("open", ["-b", bundleId], { signal: info.signal });
      }
    },
    async observe({ signal }) {
      const { root, frame } = await read(signal);
      return { root, viewport: { width: frame.width, height: frame.height } };
    },
    async locate(expression, { signal }) {
      const { root } = await read(signal);
      return resolveExpression(expression, [root]);
    },
    ...(interactive && {
      actions: ["tap", "fill"] as const,
      async perform(ref, action, { signal }) {
        if (action.kind !== "tap" && action.kind !== "fill")
          throw new EngineError("UNSUPPORTED_CAPABILITY", "Unsupported Cursor action", {
            retryable: false,
          });
        const { controls, frame } = await read(signal);
        const node = controls.get(ref.id);
        if (!node)
          throw new EngineError("NODE_STALE", "Cursor control changed", { retryable: true });
        if (!node.rect || node.states?.disabled || node.states?.hidden)
          throw new EngineError("NOT_ACTIONABLE", "Cursor control unavailable", {
            retryable: true,
          });
        if (node.name === "Log Out") throw new Error("The account check is read-only.");
        const { x, y, width, height } = node.rect;
        const point = [
          "--x",
          String(frame.x + x + width / 2),
          "--y",
          String(frame.y + y + height / 2),
        ];
        if (action.kind === "fill") {
          if (node.name !== "Prompt" || node.value !== "" || !testText.test(action.value))
            throw new Error("Expected an empty Cursor prompt and test message");
          await call("fill", signal, [...point, "--text", action.value]);
        } else if (node.role === "combobox" || node.name === "This Mac") {
          const picker =
            node.role === "combobox"
              ? ["AXComboBox", ", select project"]
              : ["AXMenuItem", "This Mac"];
          try {
            await run(
              "swift",
              ["../cursor/press-picker.swift", bundleId, point[1], point[3], ...picker],
              { signal },
            );
          } catch (error) {
            const code = (error as { code?: number }).code;
            if (code === 4 || code === 2)
              throw new EngineError("NODE_STALE", "Cursor picker moved", { retryable: true });
            throw new Error("Could not activate the Cursor picker.", { cause: error });
          }
        } else await call("press", signal, point);
      },
    }),
  });
}
