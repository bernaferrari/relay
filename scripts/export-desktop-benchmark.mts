import { lstat, writeFile } from "node:fs/promises";
import { extname, isAbsolute, join, resolve } from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import {
  measure,
  parseBenchmark,
  readBenchmarkEnvironment,
  summarize,
} from "../packages/e2e/scripts/desktop-benchmark.js";
import {
  mapCases,
  mapHistory,
  parseIDEReport,
  type RecordSummary,
} from "../packages/e2e/scripts/ide-showcase.js";
import { readEvidence } from "../packages/e2e/src/fleet-report.js";
import { runnerVersion, sha } from "../packages/e2e/src/fleet-plan.js";
import { renderMap } from "./export-ide-map.mts";

const usage =
  "pnpm map:e2e:benchmark --benchmark NAME [--benchmark ANOTHER] [--allow-partial] --out /absolute/new.html";
const local = resolve(import.meta.dirname, "../packages/e2e/examples/cursor-ide/.relay");
const digest = /^[a-f0-9]{64}$/;
type Sample = ReturnType<typeof measure>;
type Run = Parameters<typeof measure>[2];

function verify(ok: unknown): asserts ok {
  if (!ok) throw Error("Benchmark evidence does not match the saved run.");
}

// Read one atomically published summary per benchmark. A running series can
// append more reports, but only samples pinned by this snapshot are eligible.
export async function benchmarkData(names: string[], allowPartial: boolean, root = local) {
  if (!names.length || names.length > 32 || new Set(names).size !== names.length)
    throw Error(usage);
  const runs: RecordSummary[] = [];
  const seen = new Set<string>();
  let planned = 0;
  let helper: "interpreted" | "compiled" | undefined;
  for (const name of names) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(name)) throw Error(usage);
    const base = join(root, "benchmarks", name);
    for (const dir of [root, join(root, "benchmarks"), base])
      verify((await lstat(dir)).isDirectory());
    const meta = JSON.parse(
      (await readEvidence(join(base, "summary.json"), 4 * 1024 ** 2)).toString(),
    );
    verify(
      meta.version === 1 &&
        meta.purpose === "benchmark" &&
        meta.runner === runnerVersion &&
        typeof meta.digest === "string" &&
        digest.test(meta.digest) &&
        Number.isSafeInteger(meta.startedAt) &&
        typeof meta.case === "string" &&
        typeof meta.mode === "string" &&
        Number.isInteger(meta.summary?.planned),
    );
    // Legacy runs always used the Swift interpreter. Helper startup is
    // included in the measured attempt, so never pool unlike launch costs.
    const current = meta.helper === undefined ? "interpreted" : meta.helper;
    verify(current === "interpreted" || current === "compiled");
    if (helper && current !== helper)
      throw Error("Export compiled and interpreted benchmarks separately.");
    helper = current;
    const plan = parseBenchmark([
      "--case",
      meta.case,
      "--mode",
      meta.mode,
      "--repeat",
      String(meta.summary.planned),
      "--out",
      name,
    ]);
    const samples: Sample[] = meta.samples;
    verify(Array.isArray(samples) && samples.length > 0 && samples.length <= plan.repeat);
    if (samples.length < plan.repeat && !allowPartial)
      throw Error(
        "This benchmark is unfinished. Use --allow-partial to export its recorded attempts.",
      );
    planned += plan.repeat;
    verify(planned <= 5000);
    let previous = meta.startedAt;
    let pinned: string | undefined;
    const verified: Sample[] = [];
    for (const [index, sample] of samples.entries()) {
      const output = join(base, String(index + 1));
      verify((await lstat(output)).isDirectory());
      const bytes = await readEvidence(join(output, "report.json"), 16 * 1024 ** 2);
      verify(sha(bytes) === sample.reportDigest);
      const parsed = parseIDEReport(bytes, seen, true);
      const run: Run = JSON.parse(bytes.toString()).run;
      const result = run.results.find((item) => item.selected);
      verify(result && digest.test(result.id) && (!pinned || result.id === pinned));
      pinned = result.id;
      verify(
        parsed.startedAt >= previous &&
          parsed.tests.length === 1 &&
          run.targets[0].engine.name === "embedded-desktop",
      );
      previous = Date.parse(parsed.date);
      // Recompute the verdict and every step from the runner report. Never
      // copy an arbitrary string or file reference from the summary to HTML.
      const measured = measure(plan.key, pinned, run, run.exitCode);
      const environment = await readBenchmarkEnvironment(output, pinned);
      verify(environment || measured.status === "blocked" || measured.status === "interrupted");
      const expected = { ...measured, environment, reportDigest: parsed.digest };
      verify(isDeepStrictEqual(sample, JSON.parse(JSON.stringify(expected))));
      verified.push(expected);
      parsed.benchmark = {
        launchMode: plan.mode === "background" ? "background" : "standard",
        environment,
        blocked: measured.status === "blocked",
      };
      runs.push(parsed);
    }
    verify(
      isDeepStrictEqual(meta.summary, JSON.parse(JSON.stringify(summarize(verified, plan.repeat)))),
    );
  }
  return {
    cases: mapCases(runs).filter((item) => item.executions > 0),
    history: mapHistory(runs),
    progress: { attempted: runs.length, planned },
  };
}

export async function exportBenchmark(args: string[], root = local) {
  const { values, tokens } = parseArgs({
    args,
    tokens: true,
    options: {
      benchmark: { type: "string", multiple: true },
      out: { type: "string" },
      "allow-partial": { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  if (values.help) return console.log(usage);
  const { benchmark, out } = values;
  if (
    !benchmark?.length ||
    !out ||
    !isAbsolute(out) ||
    extname(out) !== ".html" ||
    tokens.filter((t) => t.kind === "option" && t.name === "out").length !== 1
  )
    throw Error(usage);
  const data = await benchmarkData(benchmark, !!values["allow-partial"], root);
  const html = await renderMap(data.cases, data.history, data.progress);
  await writeFile(out, html, { mode: 0o600, flag: "wx" });
  console.log(
    "Verified",
    data.progress.attempted,
    "of",
    data.progress.planned,
    "planned attempts.",
  );
}

if (import.meta.main) {
  try {
    await exportBenchmark(process.argv.slice(2));
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    console.error(
      message === usage || message.startsWith("This benchmark is unfinished.")
        ? message
        : "Could not export the benchmark. Verify the saved summary, reports, desktop metadata and new output path.",
    );
    process.exitCode = 1;
  }
}
