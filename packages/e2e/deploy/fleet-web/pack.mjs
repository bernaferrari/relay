// Build a portable, runtime-only Fleet gateway. Keep coordinator credentials,
// dev servers, package managers and test runners out of the release directory.
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire, isBuiltin } from "node:module";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

const root = resolve(import.meta.dirname, "../../../..");
const buildTools = createRequire(join(root, "packages/mcp/package.json"));
const entry = "packages/server/src/fleet-web/cli.ts";
const assetPath = /^assets\/[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(?:js|css|woff2?|png|svg)$/;
const webFiles = new Set(["fleet.html", "relay-icon.png", "relay-theme-preload.js"]);

export async function readAssets(directory) {
  const assets = new Map();
  if (!(await lstat(directory)).isDirectory()) throw Error("Build Fleet Web before packaging.");
  for (const item of await readdir(directory, { withFileTypes: true })) {
    if (item.name === "assets" && item.isDirectory()) {
      for (const file of await readdir(join(directory, "assets"), { withFileTypes: true })) {
        const path = "assets/" + file.name;
        if (!file.isFile() || !assetPath.test(path))
          throw Error("Unexpected browser asset. Use a fresh Fleet Web build.");
        assets.set("dist-fleet/" + path, await readFile(join(directory, path)));
      }
    } else {
      if (!item.isFile() || !webFiles.has(item.name))
        throw Error("Unexpected release file. Use a fresh Fleet Web build.");
      assets.set("dist-fleet/" + item.name, await readFile(join(directory, item.name)));
    }
  }
  if (
    !assets.has("dist-fleet/fleet.html") ||
    ![...assets.keys()].some(
      (name) => name.startsWith("dist-fleet/assets/") && name.endsWith(".js"),
    )
  )
    throw Error("Fleet Web browser build is incomplete.");
  return assets;
}

async function bundleGateway() {
  // Use the existing pinned build tool with the same workspace resolution as
  // the MCP build. No install is required on the destination machine.
  const { build } = buildTools("esbuild");
  const bundle = await build({
    absWorkingDir: root,
    entryPoints: [entry],
    bundle: true,
    platform: "node",
    target: "node24",
    format: "esm",
    legalComments: "eof",
    write: false,
    metafile: true,
    outfile: "fleet.mjs",
  });
  for (const output of Object.values(bundle.metafile.outputs)) {
    if (output.imports.some(({ path }) => !isBuiltin(path))) {
      throw Error("Gateway release must not require additional runtime packages.");
    }
  }
  if (bundle.outputFiles.length !== 1) throw Error("Expected one Fleet Web gateway bundle.");
  return bundle.outputFiles[0].contents;
}

export async function pack(out, assets = join(root, "packages/app/out/fleet")) {
  const files = await readAssets(assets);
  files.set("fleet.mjs", await bundleGateway());
  for (const file of ["Dockerfile", "relay-fleet-web.service", "relay-fleet-web.nginx.conf"]) {
    files.set(file, await readFile(join(import.meta.dirname, file)));
  }
  const checksums = [...files.keys()]
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((name) => createHash("sha256").update(files.get(name)).digest("hex") + "  " + name + "\n")
    .join("");
  // A new path is required. Never overwrite an installed or previous release.
  await mkdir(out);
  try {
    await mkdir(join(out, "dist-fleet/assets"), { recursive: true });
    for (const [name, data] of files) {
      await writeFile(join(out, name), data, { flag: "wx", mode: 0o644 });
    }
    await writeFile(join(out, "SHA256SUMS"), checksums, { flag: "wx", mode: 0o644 });
  } catch (error) {
    await rm(out, { recursive: true, force: true });
    throw error;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { out: { type: "string" } } });
  if (!values.out?.trim()) {
    console.error("Use pnpm fleet:web:pack --out /path/to/new-release");
    process.exitCode = 2;
  } else {
    const out = resolve(values.out);
    await pack(out);
    console.log("Fleet Web release written to " + out);
  }
}
