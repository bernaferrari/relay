import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { constants } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { treeDigest } from "./fleet-plan.js";
import { stageInputs } from "./repair.js";

export async function reviewPath(input: { project: string; run: string; out: string }) {
  const root = await realpath(input.project);
  const run = await realpath(input.run);
  const output = join(await realpath(dirname(resolve(input.out))), basename(resolve(input.out)));
  if ([root, run].some((source) => output === source || output.startsWith(source + sep)))
    throw new Error("Choose an output path outside the project and evidence");
  return output;
}

/** Stage a review copy only. Neither the reviewed checkout nor past evidence is writable here. */
export async function stageRepair(input: {
  run: string;
  project: string;
  proposal: string;
  out: string;
}) {
  const { proposal, bytes } = await stageInputs(input);
  const root = await realpath(input.project);
  const output = await reviewPath(input);
  const skip = new Set(["node_modules", ".git", ".relay", ".e2e", ".DS_Store"]);
  async function copy(prefix: string) {
    for (const item of await readdir(join(root, prefix), { withFileTypes: true })) {
      if (skip.has(item.name)) continue;
      const name = join(prefix, item.name);
      const dest = join(output, name);
      if (item.isDirectory()) {
        await mkdir(dest, { mode: 0o700 });
        await copy(name);
      } else if (!item.isFile())
        throw new Error("Use a reviewed project with ordinary files and directories");
      else if (name === proposal.file) await writeFile(dest, bytes, { flag: "wx", mode: 0o600 });
      else await copyFile(join(root, name), dest, constants.COPYFILE_EXCL);
    }
  }
  const modules = await realpath(join(root, "node_modules"));
  if (!(await lstat(modules)).isDirectory())
    throw new Error("Install the pinned dependencies before staging");
  await mkdir(output, { mode: 0o700 });
  try {
    await copy("");
    await symlink(modules, join(output, "node_modules"), "dir");
    if ((await treeDigest(output, true)) !== proposal.projectDigest)
      throw new Error("Staged source differs from the reviewed change");
    return { status: "staged", caseId: proposal.caseId, projectDigest: proposal.projectDigest };
  } catch (error) {
    await rm(output, { recursive: true, force: true });
    throw error;
  }
}
