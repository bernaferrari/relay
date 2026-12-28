import { parseArgs } from "node:util";
import { publishMedia } from "../src/host-media.js";
const help =
  "pnpm e2e:host:media --run RECEIPT_DIR --project WORKER_PROJECT --index BATCH --out PRIVATE_DIR --reviewed [--include-logs]";
async function main() {
  const { values: v } = parseArgs({
    options: {
      run: { type: "string" },
      project: { type: "string" },
      index: { type: "string" },
      out: { type: "string" },
      reviewed: { type: "boolean" },
      "include-logs": { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  if (v.help) return console.log(help);
  if (!v.run || !v.project || !v.index || !v.out || !v.reviewed) throw Error();
  console.log(
    JSON.stringify(
      await publishMedia({
        run: v.run,
        project: v.project,
        index: Number(v.index),
        destination: v.out,
        logs: v["include-logs"] === true,
      }),
    ),
  );
}
main().catch(() => {
  console.error(
    "Check the reviewed capture directory, report integrity and private output.\n" + help,
  );
  process.exitCode = 2;
});
