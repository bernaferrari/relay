import { execFile } from "node:child_process";
import { constants } from "node:fs";
import {
  access,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, sep } from "node:path";
import { promisify } from "node:util";
import { runnerVersion, treeDigest } from "./fleet-plan.js";
import { readPlan } from "./fleet-report.js";
import { atomicJson } from "./import-run.js";
import { pinnedE2EProject } from "./project.js";

export type PreflightOptions = {
  project: string;
  artifact: string;
  run?: string;
  probePool?: string;
};
type Check = { id: string; passed: boolean; message: string };
const present = async (file: string) => (await lstat(file)).isFile();

async function metadata(file: string) {
  const info = await lstat(file);
  if (!info.isFile() || info.size > 2 * 1024 * 1024) throw Error();
  return readFile(file, "utf8");
}

// In-tree examples use this workspace's exact dependency pins and driver.
// Never follow a config import to an arbitrary parent package or load its code.
function layout(project: string) {
  const root = join(import.meta.dirname, "..");
  const example = dirname(project) === join(root, "examples");
  return {
    example,
    manifest: join(example ? root : project, "package.json"),
    driver: example ? join(root, "desktop") : join(project, "driver"),
    engine: example ? "../../desktop/engine.ts" : "./driver/engine.ts",
  };
}

// Resolve metadata only. Never import from an unreviewed project or run a binary
// selected by it. Only known project layouts are supported.
async function desktopDependencies(project: string) {
  const require = createRequire(join(project, "package.json"));
  const { devDependencies: pins } = JSON.parse(await metadata(layout(project).manifest));
  const driver = require.resolve("@e2e-dev/desktop");
  const desktop = JSON.parse(await metadata(join(dirname(driver), "../package.json")));
  if (
    desktop.name !== "@e2e-dev/desktop" ||
    desktop.version !== pins["@e2e-dev/desktop"] ||
    !/^\d+\.\d+\.\d+$/.test(desktop.version)
  )
    return false;
  if (process.platform === "darwin") {
    const name = "@e2e-dev/desktop-darwin-" + process.arch;
    const native = createRequire(driver).resolve(name);
    const binding = JSON.parse(await metadata(join(dirname(native), "package.json")));
    if (
      binding.name !== name ||
      binding.version !== desktop.optionalDependencies[name] ||
      !(await present(native))
    )
      return false;
  }
  const config = await metadata(join(project, "e2e.config.ts"));
  if (config.includes(layout(project).engine))
    return (
      (await present(join(layout(project).driver, "engine.ts"))) &&
      (await present(join(layout(project).driver, "accessibility.swift")))
    );
  return config.includes("@e2e-dev/desktop");
}

async function browserDependencies(project: string, required: boolean) {
  const { devDependencies: pins } = JSON.parse(await metadata(layout(project).manifest));
  if (!required && (!pins?.["playwright-core"] || layout(project).example)) return true;
  const require = createRequire(join(project, "package.json"));
  const pkg = require.resolve("playwright-core/package.json");
  const manifest = JSON.parse(await metadata(pkg));
  if (
    manifest.name !== "playwright-core" ||
    manifest.version !== pins["playwright-core"] ||
    !(await present(require.resolve("playwright-core")))
  )
    return false;
  if (!required) return true;
  const { browsers } = JSON.parse(await metadata(join(dirname(pkg), "browsers.json")));
  const revision = browsers.find(
    (item: { name: string }) => item.name === "chromium-headless-shell",
  )?.revision;
  if (typeof revision !== "string" || !/^\d+$/.test(revision)) return false;
  const cache =
    process.env.PLAYWRIGHT_BROWSERS_PATH === "0"
      ? join(dirname(pkg), ".local-browsers")
      : process.env.PLAYWRIGHT_BROWSERS_PATH || join(homedir(), "Library/Caches/ms-playwright");
  if (!isAbsolute(cache)) return false;
  const shell = join(
    cache,
    "chromium_headless_shell-" + revision,
    "chrome-headless-shell-mac-" + (process.arch === "x64" ? "x64" : "arm64"),
    "chrome-headless-shell",
  );
  await access(shell, constants.X_OK);
  return (
    (await present(join(project, "driver/browser.ts"))) &&
    (await present(join(project, "driver/browser-sign-in.ts")))
  );
}

// No target executable, shell, developer tool shim, or inherited project env.
async function system(path: string, args: string[]) {
  const { stdout } = await promisify(execFile)(path, args, {
    cwd: "/",
    env: { PATH: "/usr/bin:/bin", HOME: homedir() },
    timeout: 6000,
    maxBuffer: 4096,
  });
  return stdout.trim();
}
async function swiftAvailable() {
  const developer = await system("/usr/bin/xcode-select", ["-p"]);
  if (!isAbsolute(developer)) return false;
  for (const path of ["usr/bin/swift", "Toolchains/XcodeDefault.xctoolchain/usr/bin/swift"]) {
    if (
      await access(join(developer, path), constants.X_OK).then(
        () => true,
        () => false,
      )
    )
      return true;
  }
  return false;
}

async function consoleState() {
  // AXIsProcessTrusted() has no prompt option. Return only the two booleans.
  const source = `ObjC.import("ApplicationServices"); ObjC.import("CoreGraphics");
const s = ObjC.deepUnwrap(ObjC.castRefToObject($.CGSessionCopyCurrentDictionary())) || {};
JSON.stringify({ active: !!(s.kCGSSessionOnConsoleKey && s.kCGSessionLoginDoneKey && !s.CGSSessionScreenIsLocked),
  trusted: Boolean($.AXIsProcessTrusted()) });`;
  const result = await system("/usr/bin/osascript", ["-l", "JavaScript", "-e", source]);
  return JSON.parse(result) as { active: boolean; trusted: boolean };
}

async function poolProbe(pool: string, options: PreflightOptions) {
  const path = await realpath(pool);
  for (const input of [options.project, options.artifact, ...(options.run ? [options.run] : [])]) {
    const source = await realpath(input);
    if (path === source || path.startsWith(source + sep)) return false;
  }
  const dir = await mkdtemp(join(path, ".relay-probe-"));
  try {
    const attempts = await Promise.allSettled([
      mkdir(join(dir, "claim")),
      mkdir(join(dir, "claim")),
    ]);
    if (
      attempts.filter((a) => a.status === "fulfilled").length !== 1 ||
      !attempts.some((a) => a.status === "rejected" && a.reason.code === "EEXIST")
    )
      return false;
    const output = join(dir, "receipt.json");
    await atomicJson(output, { revision: 1 });
    await atomicJson(output, { revision: 2 });
    return JSON.parse(await metadata(output)).revision === 2;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Metadata and byte checks only. Test discovery always requires a separate trusted command. */
export async function preflight(options: PreflightOptions) {
  const checks: Check[] = [];
  async function check(id: string, ok: string, fix: string, probe: () => Promise<boolean>) {
    const passed = await probe().catch(() => false);
    checks.push({ id, passed, message: passed ? ok : fix });
  }
  const { artifact, run, probePool } = options;
  const project = await realpath(options.project).catch(() => options.project);
  let projectDigest: string | undefined;
  let artifactDigest: string | undefined;
  let browser = false;
  let embedded = false;
  await check(
    "project",
    "Desktop project and test files found.",
    "Use a readable generated project with a build override, tests and no external source links.",
    async () => {
      if (!(await lstat(join(project, "tests"))).isDirectory()) return false;
      const config = await metadata(join(project, "e2e.config.ts"));
      projectDigest = await treeDigest(project, true);
      embedded = config.includes(layout(project).engine);
      const tests = (await readdir(join(project, "tests"))).filter((name) =>
        name.endsWith(".e2e.ts"),
      );
      for (const name of tests) {
        if ((await metadata(join(project, "tests", name))).includes("approveDesktopSignIn"))
          browser = true;
      }
      return Boolean(tests.length && config.includes("RELAY_FLEET_ARTIFACT"));
    },
  );
  await check(
    "artifact",
    "Application bundle fingerprinted.",
    "Choose a readable .app with its own Info.plist and executable.",
    async () => {
      const root = await realpath(artifact);
      const plist = join(root, "Contents/Info.plist");
      if (!root.endsWith(".app") || !(await present(plist))) return false;
      artifactDigest = await treeDigest(root);
      if (process.platform !== "darwin") return true;
      const name = await system("/usr/bin/plutil", [
        "-extract",
        "CFBundleExecutable",
        "raw",
        "-o",
        "-",
        plist,
      ]);
      if (!name || name.includes("/") || name === "..") return false;
      const binary = join(root, "Contents/MacOS", name);
      await access(binary, constants.X_OK);
      return (await stat(binary)).isFile();
    },
  );
  if (run)
    await check(
      "plan",
      "Both fingerprints match the verified macOS plan.",
      "Check the plan, project revision and exact app build on this worker.",
      async () => {
        if (!(await present(join(run, "plan.json")))) return false;
        const plan = await readPlan(run);
        return (
          plan.target === "macOS" &&
          projectDigest === plan.projectDigest &&
          artifactDigest === plan.artifactDigest
        );
      },
    );
  await check(
    "runner",
    "Pinned E2E runner " + runnerVersion + " found.",
    "Install the exact pinned E2E runner and use Node 24.8 or later.",
    async () => {
      const [major, minor] = process.versions.node.split(".").map(Number);
      const { devDependencies } = JSON.parse(await metadata(layout(project).manifest));
      const runner = await pinnedE2EProject(project);
      return (
        (major > 24 || (major === 24 && minor >= 8)) &&
        devDependencies.e2e === runnerVersion &&
        (await present(runner.executable)) &&
        (await present(createRequire(join(runner.root, "package.json")).resolve("e2e/runner")))
      );
    },
  );
  await check(
    "driver",
    "Desktop driver files and dependencies found.",
    "Restore the pinned desktop packages, native binding and generated driver files.",
    async () => desktopDependencies(await realpath(project)),
  );
  await check(
    "browser",
    browser ? "Browser driver and headless shell found." : "Browser dependency check passed.",
    "Restore the pinned browser driver and install its Chromium headless shell.",
    async () => browserDependencies(await realpath(project), browser),
  );
  if (browser)
    await check(
      "credentials",
      "Private session file found. Its contents were not read.",
      "Provision the worker's private browser directory and owner-only session.json.",
      async () => {
        const path = process.env.RELAY_BROWSER_HOME ?? join(homedir(), ".relay/browser-sign-in");
        const dir = await lstat(path);
        const file = await lstat(join(path, "session.json"));
        return (
          isAbsolute(path) &&
          Buffer.byteLength(join(path, "approval.sock")) < 104 &&
          dir.isDirectory() &&
          file.isFile() &&
          file.nlink === 1 &&
          file.size > 0 &&
          file.size <= 16_384 &&
          [dir, file].every((entry) => entry.uid === process.getuid?.() && !(entry.mode & 0o077))
        );
      },
    );
  const state =
    process.platform === "darwin" ? await consoleState().catch(() => undefined) : undefined;
  await check(
    "session",
    "Active unlocked macOS console.",
    "Run from the unlocked macOS console under the dedicated worker login.",
    async () => state?.active === true && (await stat("/dev/console")).uid === process.getuid?.(),
  );
  await check(
    "accessibility",
    "Accessibility probe is trusted.",
    "Check Accessibility for the actual worker launcher in System Settings.",
    async () => state?.trusted === true,
  );
  if (embedded)
    await check(
      "swift",
      "Swift toolchain found.",
      "Select an installed Swift toolchain for the embedded driver.",
      swiftAvailable,
    );
  if (probePool)
    await check(
      "pool",
      "Local claim and receipt replacement succeeded.",
      "Use an existing writable pool outside the project, app and run directories with atomic mkdir and rename.",
      () => poolProbe(probePool, options),
    );
  return {
    status: checks.every((check) => check.passed) ? ("ready" as const) : ("blocked" as const),
    discovery: "not-run" as const,
    projectDigest,
    artifactDigest,
    checks,
  };
}
