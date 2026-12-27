import { writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { investigateFleet } from "../src/fleet-investigate.js";

const help = "investigate --run DIR [--previous EARLIER_DIR] [--out NEW.json]";
try {
  const { values, tokens } = parseArgs({
    tokens: true,
    options: {
      run: { type: "string" },
      previous: { type: "string" },
      out: { type: "string" },
      help: { type: "boolean" },
    },
  });
  const names = tokens.flatMap((t) => (t.kind === "option" ? [t.name] : []));
  if (values.help) console.log(help);
  else if (
    !values.run ||
    new Set(names).size !== names.length ||
    values.previous === "" ||
    values.out === ""
  ) {
    console.error(help);
    process.exitCode = 3;
  } else {
    const results = await investigateFleet(values.run, values.previous);
    const output = JSON.stringify(results, null, 2);
    if (values.out) {
      await writeFile(values.out, output + "\n", { mode: 0o600, flag: "wx" });
      console.log(
        JSON.stringify({
          status: results.status,
          affectedCases: results.affectedCases,
          groups: results.groups.length,
        }),
      );
    } else console.log(output);
    process.exitCode = results.status === "passed" ? 0 : results.status === "failed" ? 1 : 3;
  }
} catch (error) {
  console.error(
    (error as NodeJS.ErrnoException)?.code === "EEXIST"
      ? "Choose a new output file"
      : "Check the run paths, plan and earlier target. " + help,
  );
  process.exitCode = 3;
}
