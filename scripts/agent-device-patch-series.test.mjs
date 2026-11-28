import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyPatchSeries } from "./agent-device-patch-series.mjs";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "patch-series-test-"));
  const dir = join(root, "repo");
  const patches = join(root, "patches");
  execFileSync("git", ["init", "-q", dir]);
  mkdirSync(patches);
  const git = (args, options = {}) =>
    execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", ...options });
  git(["config", "user.email", "test@example.com"]);
  git(["config", "user.name", "test"]);
  writeFileSync(join(dir, "alpha.txt"), "alpha base\n");
  writeFileSync(join(dir, "beta.txt"), "beta base\nline two\nline three\n");
  git(["add", "-A"]);
  git(["commit", "-qm", "base"]);
  return {
    dir,
    git,
    patches,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

function makePatch(dir, git, patches, name, mutate, message) {
  const snapshot = {
    "alpha.txt": readFileSync(join(dir, "alpha.txt"), "utf8"),
    "beta.txt": readFileSync(join(dir, "beta.txt"), "utf8"),
  };
  mutate();
  git(["add", "-A"]);
  git(["commit", "-qm", message]);
  const patch = git(["format-patch", "-1", "--stdout"]);
  writeFileSync(join(patches, name), patch);
  git(["reset", "--hard", "-q", "HEAD~1"]);
  for (const [file, text] of Object.entries(snapshot)) writeFileSync(join(dir, file), text);
  return join(patches, name);
}

test("clean application, complete repeat, and real index untouched", () => {
  const { dir, git, patches, cleanup } = fixture();
  try {
    const first = makePatch(
      dir,
      git,
      patches,
      "0001.patch",
      () => {
        writeFileSync(join(dir, "alpha.txt"), "alpha base\nalpha patched\n");
      },
      "first",
    );
    applyPatchSeries(dir, [first]);
    assert.match(readFileSync(join(dir, "alpha.txt"), "utf8"), /alpha patched/);
    applyPatchSeries(dir, [first]);
    assert.match(readFileSync(join(dir, "alpha.txt"), "utf8"), /alpha patched/);
    assert.equal(git(["diff", "--cached", "--name-only"]), "", "no staged entries");
  } finally {
    cleanup();
  }
});

test("prior prefix advances by only the remaining delta including introduced files", () => {
  const { dir, git, patches, cleanup } = fixture();
  try {
    const first = makePatch(
      dir,
      git,
      patches,
      "0001.patch",
      () => {
        writeFileSync(join(dir, "alpha.txt"), "alpha base\nalpha patched\n");
      },
      "first",
    );
    const second = makePatch(
      dir,
      git,
      patches,
      "0002.patch",
      () => {
        writeFileSync(join(dir, "beta.txt"), "beta base\nline two patched\nline three\n");
        writeFileSync(join(dir, "gamma.txt"), "introduced\n");
      },
      "second",
    );
    rmSync(join(dir, "gamma.txt"), { force: true });
    applyPatchSeries(dir, [first]);
    assert.equal(existsSync(join(dir, "gamma.txt")), false);
    applyPatchSeries(dir, [first, second]);
    assert.match(readFileSync(join(dir, "beta.txt"), "utf8"), /line two patched/);
    assert.equal(readFileSync(join(dir, "gamma.txt"), "utf8"), "introduced\n");
  } finally {
    cleanup();
  }
});

test("overlapping edits across the series apply in order", () => {
  const { dir, git, patches, cleanup } = fixture();
  try {
    writeFileSync(join(dir, "alpha.txt"), "alpha base\nfirst edit\n");
    git(["add", "-A"]);
    git(["commit", "-qm", "first"]);
    writeFileSync(join(patches, "0001.patch"), git(["format-patch", "-1", "--stdout"]));
    const first = join(patches, "0001.patch");
    writeFileSync(join(dir, "alpha.txt"), "alpha base\nfirst edit\nsecond edit\n");
    git(["add", "-A"]);
    git(["commit", "-qm", "second"]);
    writeFileSync(join(patches, "0002.patch"), git(["format-patch", "-1", "--stdout"]));
    const second = join(patches, "0002.patch");
    git(["reset", "--hard", "-q", "HEAD~2"]);
    applyPatchSeries(dir, [first, second]);
    assert.equal(
      readFileSync(join(dir, "alpha.txt"), "utf8"),
      "alpha base\nfirst edit\nsecond edit\n",
    );
  } finally {
    cleanup();
  }
});

test("unrelated staged and working files are preserved", () => {
  const { dir, git, patches, cleanup } = fixture();
  try {
    const patch = makePatch(
      dir,
      git,
      patches,
      "0001.patch",
      () => {
        writeFileSync(join(dir, "alpha.txt"), "alpha base\nalpha patched\n");
      },
      "first",
    );
    writeFileSync(join(dir, "beta.txt"), "beta base\nuser edit\nline three\n");
    writeFileSync(join(dir, "untracked.txt"), "untracked user file\n");
    git(["add", "untracked.txt"]);
    applyPatchSeries(dir, [patch]);
    assert.match(readFileSync(join(dir, "beta.txt"), "utf8"), /user edit/);
    assert.equal(readFileSync(join(dir, "untracked.txt"), "utf8"), "untracked user file\n");
    assert.deepEqual(git(["diff", "--cached", "--name-only"]).trim(), "untracked.txt");
  } finally {
    cleanup();
  }
});

test("unknown local modification of a patch-touched file rejects unchanged", () => {
  const { dir, git, patches, cleanup } = fixture();
  try {
    const patch = makePatch(
      dir,
      git,
      patches,
      "0001.patch",
      () => {
        writeFileSync(join(dir, "alpha.txt"), "alpha base\nalpha patched\n");
      },
      "first",
    );
    writeFileSync(join(dir, "alpha.txt"), "alpha base\nunknown local edit\n");
    const before = readFileSync(join(dir, "alpha.txt"), "utf8");
    assert.throws(() => applyPatchSeries(dir, [patch]), /unknown modifications/);
    assert.equal(readFileSync(join(dir, "alpha.txt"), "utf8"), before);
  } finally {
    cleanup();
  }
});
