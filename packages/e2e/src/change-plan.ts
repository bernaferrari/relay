import { execFile } from "node:child_process";
import { isBuiltin } from "node:module";
import { readFile, realpath, stat } from "node:fs/promises";
import { dirname, extname, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import type { TestFilter } from "e2e";

type Candidate = { id: string; file: string; kind?: string; setupFile?: string };
type Changes = { base: string; root: string; files: readonly string[] };

export async function gitChanges(
  project: string,
  ref: string,
  signal: AbortSignal,
): Promise<Changes | undefined> {
  if (!ref.trim() || ref.startsWith("-")) return;
  const git = async (cwd: string, ...args: string[]) => {
    const { stdout } = await promisify(execFile)("git", args, {
      cwd,
      signal,
      encoding: "buffer",
      maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_OPTIONAL_LOCKS: "0" },
    });
    return new TextDecoder("utf-8", { fatal: true }).decode(stdout);
  };
  try {
    const root = await realpath(
      (await git(project, "rev-parse", "--show-toplevel")).replace(/\r?\n$/, ""),
    );
    const commit = (
      await git(root, "rev-parse", "--verify", "--end-of-options", ref + "^{commit}")
    ).trim();
    const base = (await git(root, "merge-base", "--all", commit, "HEAD")).trim();
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(base) || (await git(root, "ls-files", "-u", "-z")))
      return;
    const tracked = await git(
      root,
      "diff",
      "--name-only",
      "--no-ext-diff",
      "--no-renames",
      "--ignore-submodules=none",
      "-z",
      base,
      "--",
    );
    const added = await git(root, "ls-files", "--others", "--exclude-standard", "-z");
    return {
      base,
      root,
      files: [...new Set((tracked + added).split("\0").filter(Boolean))].sort(),
    };
  } catch {
    signal.throwIfAborted();
    return;
  }
}

function safePath(name: string) {
  return (
    !!name &&
    !/[\\\p{Cc}]/u.test(name) &&
    !name.split("/").some((p) => !p || p === "." || p === "..")
  );
}

const extensions = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".mts", ".cjs", ".cts", ".json"];
async function dependency(root: string, from: string, spec: string) {
  if (isBuiltin(spec) || /^(?:e2e|@e2e-dev\/[\w.-]+|vite)(?:\/|$)/.test(spec)) return;
  if (!/^\.\.?\//.test(spec) || /[?#%\\]/.test(spec)) throw Error();
  const path = resolve(dirname(from), spec);
  if (!safePath(relative(root, path))) throw Error();
  const ext = extname(path);
  const options = ext ? [path] : extensions.flatMap((e) => [path + e, join(path, "index" + e)]);
  if (/^\.[cm]?js(x)?$/.test(ext))
    options.push(path.slice(0, -ext.length) + ext.replace("js", "ts"));
  const matches = [];
  for (const file of options) {
    const info = await stat(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
    });
    if (info?.isFile()) matches.push(file);
  }
  if (matches.length !== 1) throw Error();
  return matches[0];
}

// Project code is collected once by e2e. Planning reads source without evaluating
// helpers a second time. A computed import cannot justify excluding any file.
async function imports(file: string, text: string) {
  if (extname(file) === ".json") {
    JSON.parse(text);
    return [];
  }
  const { parseSync } = await import("vite");
  const { module, errors, program } = parseSync(file, text);
  if (errors.length) throw Error();
  const specs = new Set(module.staticImports.map((item) => item.moduleRequest.value));
  for (const statement of module.staticExports) {
    for (const entry of statement.entries)
      if (entry.moduleRequest) specs.add(entry.moduleRequest.value);
  }
  // Treat CommonJS, glob and computed loaders as unknown instead of trying
  // to execute or approximate them while planning.
  function check(value: unknown) {
    if (!value || typeof value !== "object") return;
    const node = value as Record<string, unknown>;
    if (node.type === "ImportExpression") {
      const source = node.source as Record<string, unknown>;
      if (source.type !== "Literal" || typeof source.value !== "string") throw Error();
      specs.add(source.value);
    }
    if (
      node.type === "TSImportEqualsDeclaration" ||
      (node.type === "Identifier" &&
        ["require", "createRequire", "glob", "globEager", "eval"].includes(String(node.name)))
    )
      throw Error();
    for (const child of Object.values(node)) check(child);
  }
  check(program);
  return [...specs];
}

export async function planChanges(
  tests: readonly Candidate[],
  project: string,
  config: string | undefined,
  changes: Changes | undefined,
  signal: AbortSignal,
) {
  const plan = (reason: string, hits?: Map<string, string[]>) => {
    const selected = tests.filter((t) => !hits || hits.has(t.file));
    return {
      version: 1,
      base: changes?.base,
      changed: changes?.files,
      reason,
      scope: selected.length === tests.length ? "full" : "affected",
      total: tests.length,
      selected: selected.map((t) => ({ id: t.id, file: t.file, via: hits?.get(t.file) })),
      omitted: tests.length - selected.length,
    };
  };
  if (!tests.length) throw Error("No runnable tests in this project.");
  if (!changes) return plan("Git could not establish a single change base.");
  if (!changes.files.length) return plan("No changed paths to narrow the selection.");
  if (!config || tests.some((t) => t.setupFile || (t.kind && t.kind !== "test")))
    return plan("Shared setup or configuration cannot be isolated.");
  if (
    changes.files.length > 10000 ||
    !changes.files.every(safePath) ||
    !tests.every((t) => safePath(t.file))
  )
    return plan("Unknown paths or too many changes.");
  const { root, files } = changes;
  const byPath = new Map<string, string[]>();
  const hits = new Map<string, string[]>();
  let bytes = 0;
  async function reachable(entry: string) {
    const pending = new Set([entry]);
    const found = new Set<string>();
    for (const file of pending) {
      signal.throwIfAborted();
      const name = relative(root, file);
      if (!safePath(name)) throw Error();
      found.add(name.normalize("NFC"));
      let deps = byPath.get(file);
      if (!deps) {
        if (
          byPath.size >= 2048 ||
          !extensions.includes(extname(file)) ||
          (await realpath(file)) !== file
        )
          throw Error();
        const info = await stat(file);
        bytes += info.size;
        if (!info.isFile() || info.size > 1024 * 1024 || bytes > 16 * 1024 * 1024) throw Error();
        const text = new TextDecoder("utf8", { fatal: true }).decode(
          await readFile(file, { signal }),
        );
        deps = [];
        for (const spec of await imports(file, text)) {
          const dep = await dependency(root, file, spec);
          if (dep) deps.push(dep);
        }
        byPath.set(file, deps);
      }
      for (const dep of deps) pending.add(dep);
    }
    return files.filter((path) => found.has(path.normalize("NFC")));
  }
  try {
    if ((await reachable(config)).length)
      return plan("Shared runner configuration or one of its dependencies changed.");
    for (const file of new Set(tests.map((t) => t.file))) {
      const affected = await reachable(resolve(project, file));
      if (affected.length) hits.set(file, affected);
    }
  } catch {
    signal.throwIfAborted();
    return plan("A source file or dependency could not be resolved safely.");
  }
  const covered = new Set([...hits.values()].flat());
  if (changes.files.some((file) => !covered.has(file)))
    return plan("Some changed paths have no known test dependency.");
  return plan("Each changed path is a test file or a static dependency.", hits);
}

/** E2E keeps serial groups and session setup together when applying filters. */
export const changeFilter: TestFilter = {
  name: "relay-changed-paths",
  async filter(tests, { projectRoot, configFile, changes, signal }) {
    if (!tests.length) return { exclude: {} };
    const plan = await planChanges(
      tests,
      projectRoot,
      configFile && resolve(changes.root, configFile),
      changes,
      signal,
    );
    const kept = new Set(plan.selected.map((t) => t.id));
    return {
      exclude: Object.fromEntries(
        tests
          .filter((t) => !kept.has(t.id))
          .map((t) => [t.id, "No changed file in this test's static imports."]),
      ),
      note: plan.reason,
    };
  },
};
