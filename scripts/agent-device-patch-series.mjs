import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Applies a patch series incrementally against the pin, using a throwaway
 * index so the vendor's real index and unrelated working-tree edits are never
 * touched. A working tree already at any series prefix advances by exactly the
 * remaining delta; unknown local modification of a patch-touched path fails
 * closed without modifying anything. */
export function applyPatchSeries(vendorDir, patchPaths) {
  const temp = mkdtempSync(join(tmpdir(), "agent-device-patch-index-"));
  try {
    const env = { ...process.env, GIT_INDEX_FILE: join(temp, "index") };
    const git = (args, options = {}) =>
      execFileSync("git", ["--literal-pathspecs", "-C", vendorDir, ...args], {
        env,
        encoding: "utf8",
        maxBuffer: 32 * 1024 * 1024,
        ...options,
      });
    const trees = [git(["rev-parse", "HEAD^{tree}"]).trim()];
    git(["read-tree", trees[0]]);
    const changed = new Set();
    for (const path of patchPaths) {
      git(["apply", "--cached", path]);
      const tree = git(["write-tree"]).trim();
      for (const name of git(["diff", "--no-renames", "--name-only", "-z", trees.at(-1), tree])
        .split("\0")
        .filter(Boolean))
        changed.add(name);
      trees.push(tree);
    }
    git(["read-tree", trees[0]]);
    const paths = [...changed];
    if (!paths.length) return;
    const actual = git(["ls-files", "--cached", "--others", "-z", "--", ...paths])
      .split("\0")
      .filter(Boolean);
    if (actual.length) git(["add", "-f", "-A", "--", ...new Set(actual)]);
    const current = git(["write-tree"]).trim();
    if (!trees.includes(current)) {
      throw new Error(
        "agent-device working tree has unknown modifications to patch-touched files; refusing to overwrite them",
      );
    }
    if (current === trees.at(-1)) return;
    const delta = git(
      ["diff", "--no-renames", "--no-ext-diff", "--no-textconv", "--binary", current, trees.at(-1)],
      { encoding: "buffer" },
    );
    git(["apply", "--check", "-"], { input: delta });
    git(["apply", "-"], { input: delta });
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
