import { writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { auditFleet } from "../src/fleet-audit.js";
import { auditPage } from "../src/fleet-audit-view.js";
import { readSuite } from "../src/suite.js";

const help = `pnpm e2e:audit --pool DIR --suite FILE [--windows 8] [--as-of YYYY-MM-DDTHH:mm:ssZ] [--html NEW.html]
Inspect 1–128 closed UTC windows, newest first. The current window is excluded.
Exit 0 for all passed, 1 for completed failures, 3 for missing or unverifiable evidence or a command error.
Write redacted JSON to stdout. No desktop actions or changes to scheduled runs.`;

function instant(value: string) {
  const time = Date.parse(value);
  if (
    !Number.isFinite(time) ||
    ![new Date(time).toISOString(), new Date(time).toISOString().replace(".000Z", "Z")].includes(
      value,
    )
  )
    throw Error();
  return time;
}

async function main() {
  const { values: v, tokens } = parseArgs({
    tokens: true,
    options: {
      help: { type: "boolean" },
      pool: { type: "string" },
      suite: { type: "string" },
      windows: { type: "string" },
      "as-of": { type: "string" },
      html: { type: "string" },
    },
  });
  if (v.help) return console.log(help);
  const seen = new Set<string>();
  for (const token of tokens) {
    if (token.kind !== "option" || seen.has(token.name) || !token.value?.trim()) throw Error();
    seen.add(token.name);
  }
  if (
    !v.pool ||
    !v.suite ||
    (v.windows && !/^\d+$/.test(v.windows)) ||
    (v.html && !/\.html$/i.test(v.html))
  )
    throw Error();
  const report = await auditFleet({
    pool: v.pool,
    suite: await readSuite(v.suite),
    windows: Number(v.windows ?? 8),
    asOf: v["as-of"] ? instant(v["as-of"]) : undefined,
  });
  if (v.html) await writeFile(v.html, auditPage(report), { flag: "wx", mode: 0o600 });
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = report.status === "healthy" ? 0 : report.status === "failed" ? 1 : 3;
}
main().catch((error) => {
  console.error(
    error?.code === "EEXIST"
      ? "Choose a new audit output path."
      : "Check the suite file, pool, UTC range and output path.\n" + help,
  );
  process.exitCode = 3;
});
