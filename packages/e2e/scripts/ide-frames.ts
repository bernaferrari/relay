import { mkdir, realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { readEvidence } from "../src/fleet-report.js";
import { parseIDEReport } from "./ide-showcase.js";
import { renderReview } from "./ide-review-page.js";
import { approval, frameBudget } from "./ide-frame-evidence.js";

const usage =
  "Usage: tsx scripts/ide-frames.ts --report /absolute/report.json [--report /absolute/another.json] --out /absolute/new-directory";

export async function prepareIDEFrames(args: string[]) {
  const {
    values: { report, out, help },
  } = parseArgs({
    args,
    options: {
      report: { type: "string", multiple: true },
      out: { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (help) {
    console.log(usage);
    return;
  }
  if (!report?.length || !report.every(isAbsolute) || !out || !isAbsolute(out)) throw Error(usage);
  const seen = new Set<string>();
  const read = frameBudget();
  const entries = [];
  const files = [];
  for (const path of report) {
    const summary = parseIDEReport(await readEvidence(path, 32 * 1024 * 1024), seen, true);
    for (const frame of summary.captures) {
      const source = frame.source;
      if (
        typeof source !== "string" ||
        isAbsolute(source) ||
        source.includes("\\") ||
        source.split("/").some((p) => !p || p === "." || p === "..")
      )
        throw Error("Invalid frame path.");
      const root = await realpath(dirname(path));
      const file = join(root, "results", source);
      if ((await realpath(file)) !== file) throw Error("A frame must be a local regular file.");
      const { original } = await read(file, frame);
      files.push({ file: frame.file, bytes: original });
      entries.push(approval(frame));
    }
  }
  if (!entries.length) throw Error("No eligible desktop screenshots in these reports.");
  await mkdir(out, { mode: 0o700 });
  const options = { mode: 0o600, flag: "wx" };
  for (const item of files) await writeFile(join(out, item.file), item.bytes, options);
  await writeFile(join(out, "review.json"), JSON.stringify(entries, null, 2) + "\n", options);
  await writeFile(join(out, "review.html"), renderReview(entries), options);
  console.log(
    `Prepared ${entries.length} private screenshots. Open review.html locally to mask and approve images for export.`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await prepareIDEFrames(process.argv.slice(2));
  } catch (error) {
    console.error(
      error instanceof Error && error.message === usage
        ? usage
        : "Could not prepare private frame review. Check for explicit local PNG captures and choose a new directory.",
    );
    process.exitCode = 1;
  }
}
