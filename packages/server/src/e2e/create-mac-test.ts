import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { lstat, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, resolve } from "node:path";
import {
  currentE2ERunnerVersion,
  macTestSchema,
  desktopTestSource,
  desktopCuaSource,
  supportsDesktopCua,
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
    const root =
      name === "playwright-core"
        ? dirname(fromRelay.resolve("playwright-core/package.json"))
        : dirname(dirname(fromRelay.resolve(name)));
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

  if (!isAbsolute(folder)) throw new Error("Choose an absolute path for the new project folder.");
  const root = resolve(folder);
  const runner = await localPackage("e2e");
  const engine = await localPackage("@e2e-dev/desktop");
  if (runner.version !== currentE2ERunnerVersion)
    throw new Error(`Install e2e ${currentE2ERunnerVersion} in Relay’s e2e workspace.`);
  if (parsed.append) {
    // Appending never changes the shared config, driver or existing tests.
    const config = join(root, "e2e.config.ts");
    if (
      !(await lstat(root)).isDirectory() ||
      !(await lstat(join(root, "tests"))).isDirectory() ||
      !(await lstat(config)).isFile()
    )
      throw Error("Choose a Relay desktop project with regular configuration and test files.");
    const existing = await readFile(config, "utf8");
    // A semantic recording needs no pointer fixture. Never enable new input
    // capabilities on an existing project just because a recording uses them.
    if (
      existing !== configuration(parsed) &&
      (parsed.physicalInput || existing !== configuration({ ...parsed, physicalInput: true }))
    ) {
      throw Error(
        "Choose a Relay desktop project with the same app and profile that supports this recording’s input settings.",
      );
    }
    if (parsed.steps?.some((s) => s.kind === "browser")) {
      for (const file of ["browser.ts", "browser-sign-in.ts"]) {
        if (!(await lstat(join(root, "driver", file)).catch(() => undefined))?.isFile())
          throw Error(
            "This project predates browser sign-in. Save the recording in a new project.",
          );
      }
    }
    await saveRecording(root, parsed);
    return;
  }
  await mkdir(root, { mode: 0o700 }).catch((error) => {
    if (error.code === "EEXIST")
      throw new Error(
        "That folder already exists. Choose a new folder or import an existing project.",
      );
    if (error.code === "ENOENT") throw new Error("The parent folder must already exist.");
    throw error;
  });
  try {
    const browser = await localPackage("playwright-core");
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
    await symlink(browser.root, join(root, "node_modules", "playwright-core"), "dir");
    await write(".gitignore", "node_modules/\n.relay/\n.relay-e2e-*.mjs\n");
    await write(
      "package.json",
      JSON.stringify(
        {
          private: true,
          type: "module",
          scripts: { test: "e2e run" },
          devDependencies: {
            e2e: runner.version,
            "@e2e-dev/desktop": engine.version,
            "playwright-core": browser.version,
          },
        },
        null,
        2,
      ) + "\n",
    );
    await write("e2e.config.ts", configuration(parsed));
    // Include browser support once, so later recordings can add a reviewed handoff
    // without modifying existing driver code or dependencies.
    const packaged = import.meta.url.endsWith(".cjs");
    const driver = packaged
      ? join(dirname(fileURLToPath(import.meta.url)), "embedded-desktop")
      : join(dirname(createRequire(import.meta.url).resolve("@relay/e2e")), "../desktop");
    await mkdir(join(root, "driver"));
    const embedded = parsed.isolatedProfile || parsed.physicalInput;
    for (const file of [
      "browser.ts",
      "browser-sign-in.ts",
      ...(embedded
        ? ["engine.ts", "agent-desktop.ts", "trace.ts", "helper-lease.ts", "accessibility.swift"]
        : []),
    ]) {
      const folder = !packaged && file === "browser-sign-in.ts" ? join(driver, "../src") : driver;
      await write("driver/" + file, await readFile(join(folder, file), "utf8"));
    }
    await saveRecording(root, parsed);
  } catch (error) {
    await rm(root, { force: true, recursive: true });
    throw error;
  }
}

function configuration(test: MacTest) {
  const { app, isolatedProfile, physicalInput } = test;
  const target = app.startsWith("/") ? { appPath: app } : { bundleId: app };
  const driver =
    isolatedProfile || physicalInput
      ? 'import { embeddedDesktop as desktop } from "./driver/engine.ts";'
      : 'import { desktop } from "@e2e-dev/desktop";';
  return `${driver}
import type { E2EConfig } from "e2e";

const artifact = process.env.RELAY_FLEET_ARTIFACT;
export default {
  targets: [{
    name: "macOS",
    engine: desktop(${physicalInput ? (isolatedProfile ? "{ physicalInput: true }" : "{ physicalInput: true, native: true }") : ""}),
    app: artifact ? { appPath: artifact } : ${JSON.stringify(target)},
  }],
  timeout: 480000,
  assertionTimeout: 25000,
  workers: 1,
  retries: 0,
  cache: "off",
  output: ".relay/upstream",
} satisfies E2EConfig;
`;
}

async function saveRecording(root: string, { append, ...test }: MacTest) {
  const source = desktopTestSource(test);
  const suffix = append ? "-" + createHash("sha256").update(source).digest("hex").slice(0, 16) : "";
  const created: string[] = [];
  const write = async (name: string, content: string) => {
    const path = join(root, name);
    await writeFile(path, content, { flag: "wx", mode: 0o600 });
    created.push(path);
  };
  try {
    if (append && source === (await readFile(join(root, "tests/launch.e2e.ts"), "utf8")))
      throw Error("That test already exists in this project.");
    await write("reviewed" + suffix + ".json", JSON.stringify(test, null, 2) + "\n");
    if (test.steps && supportsDesktopCua(test))
      await write("replay" + suffix + ".cua.js", desktopCuaSource(test));
    await write("tests/" + (append ? "recording" + suffix : "launch") + ".e2e.ts", source);
  } catch (error) {
    await Promise.all(created.map((path) => rm(path, { force: true })));
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      throw Error("That recording already exists in this project.");
    throw error;
  }
}
