import { cp, readFile, realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

// The runner spawns its own CLI and loads native modules. Preserve package
// boundaries and licenses, without copying a checkout's pnpm symlinks or extras.
export async function bundleDesktopRuntime(server) {
  if (process.platform !== "darwin") return;
  const workspace = fileURLToPath(new URL("../../e2e/package.json", import.meta.url));
  for (const file of [
    "engine.ts",
    "agent-desktop.ts",
    "trace.ts",
    "helper-lease.ts",
    "accessibility.swift",
    "browser.ts",
    "browser-sign-in.ts",
  ]) {
    const folder = file === "browser-sign-in.ts" ? "src" : "desktop";
    await cp(
      fileURLToPath(new URL("../../e2e/" + folder + "/" + file, import.meta.url)),
      join(server, "embedded-desktop", file),
    );
  }
  const versions = new Map();
  async function include(parent, name, optional = false) {
    const paths = createRequire(parent).resolve.paths(name) ?? [];
    let root;
    for (const dir of paths) {
      try {
        root = await realpath(join(dir, name));
        break;
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
    if (!root) {
      if (optional) return;
      throw new Error("Missing desktop dependency " + name);
    }
    const file = join(root, "package.json");
    const pkg = JSON.parse(await readFile(file, "utf8"));
    if (pkg.name !== name || (versions.has(name) && versions.get(name) !== pkg.version))
      throw new Error("Cannot flatten desktop dependency " + name + "@" + pkg.version);
    if (versions.has(name)) return;
    versions.set(name, pkg.version);
    await cp(root, join(server, "node_modules", name), {
      recursive: true,
      filter: (p) => basename(p) !== "node_modules",
    });
    for (const child of Object.keys({
      ...pkg.dependencies,
      ...pkg.optionalDependencies,
      ...pkg.peerDependencies,
    })) {
      if (pkg.peerDependenciesMeta?.[child]?.optional) continue;
      await include(file, child, Boolean(pkg.optionalDependencies?.[child]));
    }
  }
  await include(workspace, "e2e");
  await include(workspace, "@e2e-dev/desktop");
  await include(workspace, "playwright-core");
  for (const binding of [
    "@e2e-dev/desktop",
    "@napi-rs/image",
    "@oxc-parser/binding",
    "@oxc-transform/binding",
  ]) {
    const name = binding + "-darwin-" + process.arch;
    if (!versions.has(name)) throw new Error("Missing native desktop binding " + name);
  }
}
