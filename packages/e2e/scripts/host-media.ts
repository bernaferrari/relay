import { setTimeout as delay } from "node:timers/promises";
import { syncApproved } from "../src/host-media-sync.js";
import { parseArgs } from "node:util";
import { publishMedia } from "../src/host-media.js";
const help =
  "pnpm e2e:host:media --run RECEIPT_DIR --project WORKER_PROJECT --index BATCH --out PRIVATE_DIR --reviewed [--include-logs | --stage-screenshots]\npnpm e2e:host:media --sync-approved PRIVATE_STAGE --out PRIVATE_MEDIA_ROOT [--watch]";
async function main() {
  const { values: v } = parseArgs({
    options: {
      run: { type: "string" },
      project: { type: "string" },
      index: { type: "string" },
      out: { type: "string" },
      reviewed: { type: "boolean" },
      "stage-screenshots": { type: "boolean" },
      "sync-approved": { type: "string" },
      watch: { type: "boolean" },
      "include-logs": { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  if (v.help) return console.log(help);
  if (v["sync-approved"]) {
    if (
      !v.out ||
      v.run ||
      v.project ||
      v.index ||
      v.reviewed ||
      v["include-logs"] ||
      v["stage-screenshots"]
    )
      throw Error();
    const stop = new AbortController();
    process.once("SIGINT", () => stop.abort());
    process.once("SIGTERM", () => stop.abort());
    do {
      const result = await syncApproved(v["sync-approved"], v.out);
      if (result.batches || result.failed || !v.watch) console.log(JSON.stringify(result));
      if (!v.watch) {
        if (result.failed) process.exitCode = 2;
        break;
      }
      await delay(15000, undefined, { signal: stop.signal }).catch((error) => {
        if (!stop.signal.aborted) throw error;
      });
    } while (!stop.signal.aborted);
    return;
  }
  if (v.watch || !v.run || !v.project || !v.index || !v.out || !v.reviewed) throw Error();
  console.log(
    JSON.stringify(
      await publishMedia({
        run: v.run,
        project: v.project,
        index: Number(v.index),
        destination: v.out,
        logs: v["include-logs"] === true,
        stageScreenshots: v["stage-screenshots"] === true,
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
