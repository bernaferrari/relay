import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { isVerificationPhoneAlias } from "@relay/protocol/qa-lab";
import { startLabBroker, type LabBrokerOptions } from "./broker.js";
import { labReceivers, labStatus, privateConfig, readLabWorker, validateWorker } from "./client.js";

const usage = `Relay QA lab for synthetic staging SMS
  pnpm qa:lab init --dir NEW_DIR --alias lab-west [--alias lab-east] --app-hash HASH [--workers 5] [--port 8787] [--url https://lab.example.test]
  pnpm qa:lab serve --config DIR/broker.json
  pnpm qa:lab status [--worker DIR/worker-1.json] [--phones]
  pnpm qa:lab rehearse`;

function integer(n: unknown, max: number) {
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 1 || n > max)
    throw Error("Expected an integer between 1 and " + max + ".");
  return n;
}

type Settings = Pick<LabBrokerOptions, "port" | "backendToken" | "workerTokens" | "receivers">;

async function init(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      dir: { type: "string" },
      alias: { type: "string", multiple: true },
      "app-hash": { type: "string" },
      workers: { type: "string", default: "1" },
      url: { type: "string" },
      port: { type: "string", default: "8787" },
    },
  });
  const aliases = values.alias ?? [];
  const appHash = values["app-hash"];
  if (
    !values.dir ||
    !appHash ||
    !/^[A-Za-z0-9+/]{11}$/.test(appHash) ||
    !aliases.length ||
    aliases.length > 64 ||
    !aliases.every(isVerificationPhoneAlias) ||
    new Set(aliases).size !== aliases.length
  )
    throw Error(
      "Provide a new directory, 1–64 distinct test phone aliases and the signed receiver's 11-character app hash.",
    );
  const port = integer(Number(values.port), 65535);
  const workers = integer(Number(values.workers), 128);
  const token = () => randomBytes(32).toString("base64url");
  const backendToken = token();
  const { url } = validateWorker({
    url: values.url ?? "http://127.0.0.1:" + port,
    token: backendToken,
  });
  const workerTokens = Array.from({ length: workers }, token);
  const receivers = Object.fromEntries(
    aliases.map((alias) => [alias, { token: token(), appHash }]),
  );
  const dir = resolve(values.dir);
  await mkdir(dir, { mode: 0o700 });
  const write = (file: string, body: object) =>
    writeFile(join(dir, file + ".json"), JSON.stringify(body, null, 2) + "\n", {
      flag: "wx",
      mode: 0o600,
    });
  await write("backend", { url, token: backendToken });
  for (const [i, token] of workerTokens.entries()) await write("worker-" + (i + 1), { url, token });
  for (const [alias, receiver] of Object.entries(receivers))
    await write("receiver-" + alias, { url, alias, token: receiver.token });
  await write("broker", { port, backendToken, workerTokens, receivers } satisfies Settings);
  console.log(
    `Created private files for ${workers} worker(s), ${aliases.length} receiver(s), the staging backend and broker. Distribute only the file for each role.`,
  );
}

async function serve(args: string[]) {
  const {
    values: { config },
  } = parseArgs({ args, options: { config: { type: "string" } } });
  if (!config) throw Error("Provide --config DIR/broker.json.");
  const data = await privateConfig(config);
  if (
    !data ||
    typeof data !== "object" ||
    Object.keys(data).sort().join(",") !== "backendToken,port,receivers,workerTokens"
  )
    throw Error("Expected a QA lab broker configuration.");
  const { port, backendToken, workerTokens, receivers } = data as Settings;
  if (
    !receivers ||
    typeof receivers !== "object" ||
    Array.isArray(receivers) ||
    Object.keys(receivers).length > 64 ||
    !Array.isArray(workerTokens) ||
    workerTokens.length > 128
  )
    throw Error("Invalid QA lab inventory.");
  const broker = await startLabBroker({
    host: "127.0.0.1",
    port: integer(port, 65535),
    database: join(dirname(resolve(config)), "lab.sqlite"),
    backendToken,
    workerTokens,
    receivers,
  });
  console.log(
    `QA lab listening on http://127.0.0.1:${broker.port} with ${Object.keys(receivers).length} receiver(s).`,
  );
  const stop = () => {
    void broker.close().catch(() => {
      process.exitCode = 1;
    });
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

async function main([command, ...args]: string[]) {
  if (!command || command === "--help") return console.log(usage);
  if (command === "init") return init(args);
  if (command === "serve") return serve(args);
  if (command === "status") {
    const {
      values: { worker, phones },
    } = parseArgs({ args, options: { worker: { type: "string" }, phones: { type: "boolean" } } });
    console.log(
      JSON.stringify(await (phones ? labReceivers : labStatus)(await readLabWorker(worker))),
    );
    return;
  }
  if (command === "rehearse" && !args.length) {
    const { rehearse } = await import("./rehearse.js");
    console.log(JSON.stringify(await rehearse()));
    return;
  }
  throw Error(usage);
}

main(process.argv.slice(2)).catch((error: unknown) => {
  const code = (error as NodeJS.ErrnoException)?.code;
  console.error(
    code === "EEXIST"
      ? "Directory already exists. Choose a new directory."
      : code?.startsWith("ERR_PARSE_ARGS")
        ? usage
        : error instanceof Error
          ? error.message
          : "QA lab command failed.",
  );
  process.exitCode = 1;
});
