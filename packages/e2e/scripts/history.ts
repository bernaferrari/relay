import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { fleetHistory } from "../src/fleet-history.js";
import { historyPage } from "../src/fleet-history-view.js";

const help = `pnpm e2e:history --pool DIR [--limit 30] [--html NEW.html] [--out NEW.json]
pnpm e2e:history --run EARLY --run LATER [--html NEW.html] [--out NEW.json]
Read up to 30 distinct plans for one target. The JSON goes to stdout unless --out is supplied.
This command does not launch a test, load project code or decide whether to release.`;

async function main() {
  const { values: v, tokens } = parseArgs({
    tokens: true,
    options: {
      run: { type: "string", multiple: true },
      pool: { type: "string" },
      limit: { type: "string" },
      html: { type: "string" },
      out: { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (v.help) return console.log(help);
  const seen = new Set<string>();
  for (const t of tokens) {
    if (t.kind !== "option" || (t.name !== "run" && seen.has(t.name)) || !t.value?.trim())
      throw Error();
    seen.add(t.name);
  }
  if (
    Boolean(v.pool) === Boolean(v.run) ||
    (v.limit && !v.pool) ||
    (v.html && v.out && resolve(v.html) === resolve(v.out))
  )
    throw Error();
  const report = await fleetHistory(
    v.pool ? { pool: v.pool, limit: Number(v.limit ?? 30) } : { runs: v.run! },
  );
  const write = (path: string, data: string) => writeFile(path, data, { flag: "wx", mode: 0o600 });
  const json = JSON.stringify(report, null, 2);
  if (v.html) await write(v.html, historyPage(report));
  if (v.out) {
    await write(v.out, json + "\n");
    console.log(JSON.stringify({ runs: report.runs.length, latest: report.latest }));
  } else console.log(json);
}
main().catch((error) => {
  console.error(
    error?.code === "EEXIST"
      ? "Choose a new output path."
      : "Check input plans, target, duplicate runs and output paths.\n" + help,
  );
  process.exitCode = 3;
});
