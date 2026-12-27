import { fileURLToPath } from "node:url";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, resolve } from "node:path";
import {
  currentE2ERunnerVersion,
  macTestSchema,
  desktopTestSource,
  recordedCursorChat,
  desktopCuaSource,
  type MacTest,
} from "@relay/protocol";

// The generated project can run immediately in a Relay checkout. Its manifest
// pins the same packages so the test is portable independently of the links.
async function localPackage(name: string) {
  try {
    const host = createRequire(import.meta.url);
    const fromRelay = import.meta.url.endsWith(".cjs")
      ? host
      : createRequire(host.resolve("@relay/e2e"));
    const root = dirname(dirname(fromRelay.resolve(name)));
    const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    if (manifest.name === name && typeof manifest.version === "string") {
      return { root, version: manifest.version as string };
    }
  } catch {
    // The runtime must be available before creating the folder.
  }
  throw new Error(
    "The desktop test engine is missing. Reinstall Relay or install its workspace dependencies.",
  );
}

export async function createMacTestProject(folder: string, input: MacTest) {
  const parsed = macTestSchema.parse(input);
  const { app } = parsed;
  if (!isAbsolute(folder)) throw new Error("Choose an absolute path for the new project folder.");
  const root = resolve(folder);
  const runner = await localPackage("e2e");
  const engine = await localPackage("@e2e-dev/desktop");
  if (runner.version !== currentE2ERunnerVersion)
    throw new Error(`Install e2e ${currentE2ERunnerVersion} in Relay’s e2e workspace.`);
  // Never merge with, overwrite or trust an existing directory, including symlinks.
  await mkdir(root, { mode: 0o700 }).catch((error) => {
    if (error.code === "EEXIST")
      throw new Error(
        "That folder already exists. Choose a new folder or import an existing project.",
      );
    if (error.code === "ENOENT") throw new Error("The parent folder must already exist.");
    throw error;
  });
  try {
    const write = (name: string, text: string) =>
      writeFile(join(root, name), text, { flag: "wx", mode: 0o600 });
    await mkdir(join(root, "tests"));
    await mkdir(join(root, "node_modules", "@e2e-dev"), { recursive: true });
    await symlink(runner.root, join(root, "node_modules", "e2e"), "dir");
    await mkdir(join(root, "node_modules", ".bin"));
    const runnerManifest = JSON.parse(await readFile(join(runner.root, "package.json"), "utf8"));
    await symlink(
      join(runner.root, runnerManifest.bin.e2e),
      join(root, "node_modules", ".bin", "e2e"),
      "file",
    );
    await symlink(engine.root, join(root, "node_modules", "@e2e-dev", "desktop"), "dir");
    await write(".gitignore", "node_modules/\n.relay/\n.relay-e2e-*.mjs\n");
    await write(
      "package.json",
      JSON.stringify(
        {
          private: true,
          type: "module",
          scripts: { test: "e2e run" },
          devDependencies: { e2e: runner.version, "@e2e-dev/desktop": engine.version },
        },
        null,
        2,
      ) + "\n",
    );
    const chat = recordedCursorChat(parsed);
    if (chat) {
      await write("reviewed.json", JSON.stringify(parsed, null, 2) + "\n");
      const driver = import.meta.url.endsWith(".cjs")
        ? join(dirname(fileURLToPath(import.meta.url)), "cursor-driver")
        : join(
            dirname(createRequire(import.meta.url).resolve("@relay/e2e")),
            "../examples/cursor-fresh",
          );
      await mkdir(join(root, "driver"));
      for (const file of [
        "engine.ts",
        "projection.ts",
        "controls.swift",
        "browser-sign-in.ts",
        "launch-cua.mjs",
      ]) {
        const source =
          file === "browser-sign-in.ts" && !import.meta.url.endsWith(".cjs")
            ? join(driver, "../cursor-fresh-live", file)
            : join(driver, file);
        await write("driver/" + file, await readFile(source, "utf8"));
      }
      await write(
        "e2e.config.ts",
        `import { freshCursor } from "./driver/engine.ts";
import type { E2EConfig } from "e2e";
export default {
  targets: [{name:"macOS",engine:freshCursor(true,${JSON.stringify({ message: chat.message, reply: chat.reply })}),app:{appPath:${JSON.stringify(chat.appPath)}}}],
  timeout: 480000, assertionTimeout: 25000, workers: 1, retries: 0, cache: "off", output: ".relay/upstream",
} satisfies E2EConfig;
`,
      );
    } else {
      const target = app.startsWith("/") ? { appPath: app } : { bundleId: app };
      await write(
        "e2e.config.ts",
        `import { desktop } from "@e2e-dev/desktop";
import type { E2EConfig } from "e2e";

export default {
  targets: [{ name: "macOS", engine: desktop(${parsed.physicalInput ? "{ physicalInput: true }" : ""}), app: ${JSON.stringify(target)} }],
  workers: 1,
  retries: 0,
  cache: "off",
  output: ".relay/upstream",
} satisfies E2EConfig;
`,
      );
    }
    await write("tests/launch.e2e.ts", desktopTestSource(parsed));
    if (parsed.steps) await write("replay.cua.js", desktopCuaSource(parsed));
  } catch (error) {
    await rm(root, { force: true, recursive: true });
    throw error;
  }
}
