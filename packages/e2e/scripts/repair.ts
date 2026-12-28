import { writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { reviewPath, stageRepair } from "../src/repair-stage.js";
import { proposeRepair, suggestRepair, verifyRepair } from "../src/repair.js";

const help = `Relay desktop selector review

  repair suggest --run FAILED --project ORIGINAL --case-hash HASH [--plan-digest DIGEST] --candidates CONTROLS.json --out NEW.json
  repair propose --run FAILED --project ORIGINAL --case ID --replacement LABEL --out NEW.json
  repair stage --run FAILED --project ORIGINAL --proposal FILE.json --out NEW_PROJECT
  repair verify --run FAILED --project NEW_PROJECT --proposal FILE.json --after NEW_RUN

Supply a private JSON array of {"role":"button","name":"Continue"} or {"testId":"continue"}.
Use the full case hash and plan digest from Fleet. Only one close match of the same kind is eligible.
Review the changed tap before running a new cycle in a disposable session.
These commands never launch an app or repeat a test. See packages/e2e/INVESTIGATE.md.`;

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === "--help" || args.includes("--help")) {
    console.log(help);
    return;
  }
  if (!["suggest", "propose", "stage", "verify"].includes(command)) throw new Error(help);
  const keys = [
    "project",
    "run",
    ...(command === "suggest"
      ? ["case-hash", "candidates"]
      : command === "propose"
        ? ["case", "replacement"]
        : ["proposal"]),
    command === "verify" ? "after" : "out",
  ];
  const allowed = command === "suggest" ? [...keys, "plan-digest"] : keys;
  const { values, tokens } = parseArgs({
    args,
    tokens: true,
    options: Object.fromEntries(allowed.map((key) => [key, { type: "string" }])),
  });
  const flags: Record<string, unknown> = values;
  const names = tokens.flatMap((t) => (t.kind === "option" ? [t.name] : []));
  if (new Set(names).size !== names.length || keys.some((key) => !names.includes(key)))
    throw new Error(help);
  const value = (key: string) => {
    const text = flags[key];
    if (typeof text !== "string" || !text.trim()) throw new Error(help);
    return text;
  };
  const common = { run: value("run"), project: value("project") };
  if (command === "suggest" || command === "propose") {
    const p =
      command === "suggest"
        ? await suggestRepair({
            ...common,
            caseHash: value("case-hash"),
            candidates: value("candidates"),
            planDigest: flags["plan-digest"] === undefined ? undefined : value("plan-digest"),
          })
        : await proposeRepair({
            ...common,
            id: value("case"),
            replacement: value("replacement"),
          });
    const output = await reviewPath({ ...common, out: value("out") });
    await writeFile(output, JSON.stringify(p, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    console.log(
      JSON.stringify({
        ...(command === "suggest"
          ? { status: "suggested", caseHash: value("case-hash") }
          : { status: "proposed", caseId: p.caseId }),
        line: p.line,
        assertions: p.assertions,
      }),
    );
    return;
  }
  const review = { ...common, proposal: value("proposal") };
  const result =
    command === "stage"
      ? await stageRepair({ ...review, out: value("out") })
      : await verifyRepair({ ...review, after: value("after") });
  console.log(JSON.stringify(result));
}
try {
  await main();
} catch (error) {
  const code = (error as NodeJS.ErrnoException)?.code;
  console.error(
    code === "EEXIST"
      ? "Choose a new output path"
      : code || !(error instanceof Error) || error.constructor !== Error
        ? "Check arguments and input files. " + help
        : error.message,
  );
  process.exitCode = 3;
}
