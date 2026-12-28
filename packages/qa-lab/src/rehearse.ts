import { labMessage } from "./envelope.js";
import { fork } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { on, once } from "node:events";
import { fileURLToPath } from "node:url";
import { startLabBroker } from "./broker.js";
import { labStatus, withLabPhones, type LabWorker } from "./client.js";

const entry = fileURLToPath(import.meta.url);
const token = () => randomBytes(32).toString("hex");

// A worker knows only its own ephemeral credentials. The parent models the
// staging service and receives the submitted synthetic fixture through IPC.
async function workerMain() {
  const [input] = await once(process, "message");
  const { worker, checkDisjoint } = input as { worker: LabWorker; checkDisjoint: boolean };
  if (checkDisjoint) {
    await withLabPhones(
      ["other"],
      async (lease) => {
        process.send!("disjoint");
        await once(process, "message");
        lease.assertActive();
      },
      { worker },
    );
  }
  await withLabPhones(
    ["shared"],
    async (lease) => {
      process.send!("held");
      await lease.enter("shared", async (code) => {
        process.send!(code);
      });
    },
    { worker, onWait: () => process.send!("queued") },
  );
  process.send!("done");
}

if (process.send && process.argv[1] === entry) {
  const orphaned = () => process.exit(1);
  process.once("disconnect", orphaned);
  workerMain().then(
    () => {
      process.off("disconnect", orphaned);
      process.disconnect?.();
    },
    () => process.exit(1),
  );
}

function spawnWorker(worker: LabWorker, checkDisjoint: boolean, signal: AbortSignal) {
  const child = fork(entry, [], {
    execArgv: entry.endsWith(".ts") ? ["--import", import.meta.resolve("tsx")] : [],
    env: {},
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  const events = on(child, "message", { signal, close: ["disconnect", "exit"] });
  const terminate = () => child.kill("SIGKILL");
  signal.addEventListener("abort", terminate, { once: true });
  const closed = new Promise<number | null>((resolve) =>
    child.once("close", (code) => {
      signal.removeEventListener("abort", terminate);
      resolve(code);
    }),
  );
  child.send({ worker, checkDisjoint });
  return {
    async expect(expected: string) {
      const event = await events.next();
      if (event.done || event.value[0] !== expected)
        throw Error("Rehearsal worker reported an unexpected result.");
    },
    resume() {
      child.send("continue");
    },
    async finish() {
      if ((await closed) !== 0) throw Error("Rehearsal worker failed to exit cleanly.");
    },
    async stop() {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await closed;
    },
  };
}

/** Exercise real worker processes and an isolated broker. All messages and
 * credentials are ephemeral. No device, provider, or user config is read. */
export async function rehearse() {
  const workers = [token(), token()];
  const backendToken = token();
  const receiverToken = token();
  const appHash = "RelayQA1234";
  const broker = await startLabBroker({
    host: "127.0.0.1",
    port: 0,
    database: ":memory:",
    backendToken,
    workerTokens: workers,
    receivers: { shared: { token: receiverToken, appHash }, other: { token: token(), appHash } },
  });
  const url = "http://127.0.0.1:" + broker.port;
  const signal = AbortSignal.timeout(20000);
  const children: ReturnType<typeof spawnWorker>[] = [];
  const config = { url, token: workers[0]! };

  async function post(path: string, bearer: string, body: object) {
    const response = await fetch(url + "/v1/" + path, {
      method: "POST",
      redirect: "error",
      signal,
      headers: { authorization: "Bearer " + bearer, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw Error("Rehearsal broker rejected a synthetic exchange.");
    return (await response.json()) as Record<string, string>;
  }

  let deliveries = 0;
  async function deliver(child: ReturnType<typeof spawnWorker>) {
    await post("ready", receiverToken, { alias: "shared" });
    const { reservationId } = await post("reservation", backendToken, { alias: "shared" });
    const { message, code } = await post("challenge", backendToken, {
      reservationId,
      alias: "shared",
      requestId: randomUUID(),
    });
    const nonce = message?.split(" ")[4];
    if (!nonce || !code || message !== labMessage("shared", nonce, code, appHash))
      throw Error("Invalid rehearsal message.");
    await post("receipt", receiverToken, { alias: "shared", nonce });
    await child.expect(code);
    await child.expect("done");
    await child.finish();
    deliveries++;
  }

  try {
    const first = spawnWorker(config, false, signal);
    children.push(first);
    await first.expect("held");
    const second = spawnWorker({ url, token: workers[1]! }, true, signal);
    children.push(second);
    await second.expect("disjoint");
    const { active: peakActive } = await labStatus(config);
    if (peakActive !== 2) throw Error("Independent lab reservations failed.");
    second.resume();
    await second.expect("queued");
    const { queued, active } = await labStatus(config);
    if (active !== 1 || queued !== 1) throw Error("Shared lab queue failed.");
    await deliver(first);
    await second.expect("held");
    await deliver(second);
    const end = await labStatus(config);
    if (end.active || end.queued || end.pending) throw Error("Rehearsal reservations remain.");
    return { workers: children.length, deliveries, queued, peakActive };
  } finally {
    await Promise.all(children.map((child) => child.stop()));
    await broker.close();
  }
}
