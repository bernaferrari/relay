import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { isVerificationPhoneAlias } from "@relay/protocol/qa-lab";

export class LabDeliveryTimeout extends Error {
  constructor() {
    super("The phone did not confirm a matching test SMS before the deadline.");
  }
}

export type LabWorker = { url: string; token: string; queueTimeoutMs?: number };
type Check = () => void | Promise<void>;
export type LabOptions = {
  worker?: LabWorker;
  /** Require an armed handset for these aliases before starting any action. */
  requireReady?: readonly string[];
  signal?: AbortSignal;
  checkpoint?: Check;
  onWait?: () => void;
};

export async function privateConfig(path: string): Promise<unknown> {
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  ).catch(() => {
    throw Error("Could not open the private QA lab configuration file. Check its path and owner.");
  });
  try {
    const info = await file.stat();
    if (
      !info.isFile() ||
      info.size > 65536 ||
      info.mode & 0o077 ||
      (process.getuid && info.uid !== process.getuid())
    ) {
      throw Error("Use a private configuration file owned by this user with mode 0600.");
    }
    try {
      return JSON.parse(await file.readFile("utf8"));
    } catch {
      throw Error("Invalid QA lab configuration JSON.");
    }
  } finally {
    await file.close();
  }
}

export function validateWorker(value: unknown): Required<LabWorker> {
  if (
    !value ||
    typeof value !== "object" ||
    !("url" in value) ||
    !("token" in value) ||
    typeof value.url !== "string" ||
    typeof value.token !== "string" ||
    Object.keys(value).some((k) => !["url", "token", "queueTimeoutMs"].includes(k)) ||
    !/^[A-Za-z0-9_~+./=-]{32,256}$/.test(value.token)
  )
    throw Error("Expected QA lab worker URL and token.");
  const url = URL.parse(value.url);
  if (
    !url ||
    ![url.origin, url.origin + "/"].includes(value.url) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    (url.protocol !== "https:" &&
      !(url.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(url.hostname)))
  )
    throw Error("Use an HTTPS broker origin or HTTP on the loopback interface.");
  const queueTimeoutMs = "queueTimeoutMs" in value ? value.queueTimeoutMs : 300000;
  if (
    typeof queueTimeoutMs !== "number" ||
    !Number.isSafeInteger(queueTimeoutMs) ||
    queueTimeoutMs < 1000 ||
    queueTimeoutMs > 3600000
  )
    throw Error("Use a QA lab queue timeout between 1 second and 1 hour.");
  return { url: url.origin, token: value.token, queueTimeoutMs };
}

export async function readLabWorker(path = process.env.RELAY_QA_LAB_WORKER): Promise<LabWorker> {
  if (!path?.trim())
    throw Error("Configure RELAY_QA_LAB_WORKER before starting an automated phone test.");
  return validateWorker(await privateConfig(path));
}

type Reply = { status: number; data: Record<string, unknown> };
export async function post(
  worker: LabWorker,
  action: string,
  body: object,
  signal?: AbortSignal,
): Promise<Reply> {
  let response: Response;
  let data: unknown;
  const timeout = AbortSignal.timeout(5000);
  try {
    response = await fetch(worker.url + "/v1/" + action, {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      headers: { authorization: "Bearer " + worker.token, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) {
      await response.body?.cancel();
    } else {
      const reader = response.body?.getReader();
      if (!reader) throw Error();
      const bytes: Buffer[] = [];
      let size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > (action === "receivers" ? 12288 : 4096)) {
          await reader.cancel();
          throw Error();
        }
        bytes.push(Buffer.from(value));
      }
      data = JSON.parse(Buffer.concat(bytes).toString());
    }
  } catch {
    signal?.throwIfAborted();
    throw Error("QA lab " + action + " failed. Check the connection and broker.");
  }
  if (!response.ok) {
    const reason =
      response.status === 401 || response.status === 403
        ? "Worker authorization failed."
        : response.status === 409
          ? "Reservation or challenge is no longer valid."
          : "Check the configured aliases and broker.";
    throw Error("QA lab " + action + " failed (" + response.status + "). " + reason);
  }
  if (!data || typeof data !== "object" || Array.isArray(data))
    throw Error("Invalid QA lab response.");
  return { status: response.status, data: data as Record<string, unknown> };
}

export async function labStatus(config: LabWorker) {
  const {
    status,
    data: { active, queued, pending },
  } = await post(validateWorker(config), "status", {});
  if (
    status !== 200 ||
    ![active, queued, pending].every(
      (n) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0,
    )
  )
    throw Error("Invalid QA lab status.");
  return { active, queued, pending };
}

export type LabReceiverStatus = { alias: string; ready: boolean; busy: boolean; queued: number };
export async function labReceivers(
  config: LabWorker,
  signal?: AbortSignal,
): Promise<LabReceiverStatus[]> {
  const {
    status,
    data: { receivers },
  } = await post(validateWorker(config), "receivers", {}, signal);
  if (status !== 200 || !Array.isArray(receivers) || receivers.length > 64)
    throw Error("Invalid QA lab inventory.");
  return receivers.map((row) => {
    if (
      !row ||
      !isVerificationPhoneAlias(row.alias) ||
      typeof row.ready !== "boolean" ||
      typeof row.busy !== "boolean" ||
      !Number.isSafeInteger(row.queued) ||
      row.queued < 0
    )
      throw Error("Invalid QA lab receiver.");
    return { alias: row.alias, ready: row.ready, busy: row.busy, queued: row.queued };
  });
}

export type LabLease = {
  /** Public correlation ID, separate from the private lease capability. */
  readonly reservationId: string;
  assertActive: () => void;
  /** Deliver only a synthetic fixture from this lab. Never read a phone inbox. */
  enter: (
    alias: string,
    fill: (fixture: string) => Promise<void>,
    timeoutMs?: number,
  ) => Promise<void>;
};

const ensure = async (signal: AbortSignal, checkpoint?: Check) => {
  signal.throwIfAborted();
  await checkpoint?.();
  signal.throwIfAborted();
};

async function poll(signal: AbortSignal) {
  await sleep(400, undefined, { signal }).catch(() => signal.throwIfAborted());
}

async function claim(
  worker: Required<LabWorker>,
  aliases: string[],
  requestId: string,
  options: LabOptions,
) {
  const timeout = AbortSignal.timeout(worker.queueTimeoutMs);
  const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
  let waiting = false;
  try {
    for (;;) {
      await ensure(signal, options.checkpoint);
      const started = Date.now();
      const { status, data } = await post(worker, "claim", { requestId, aliases }, signal);
      if (
        status === 200 &&
        data.status === "held" &&
        typeof data.leaseId === "string" &&
        /^[a-f0-9-]{36}$/.test(data.leaseId)
      )
        return { leaseId: data.leaseId, started };
      if (status !== 202 || data.status !== "waiting") throw Error("Invalid QA lab claim.");
      if (!waiting) options.onWait?.();
      waiting = true;
      await poll(signal);
    }
  } catch (error) {
    if (timeout.aborted) throw Error("Timed out waiting for the shared verification phone.");
    throw error;
  }
}

async function acknowledge(
  worker: LabWorker,
  action: "renew" | "release" | "cancel",
  body: object,
  signal?: AbortSignal,
) {
  const { status, data } = await post(worker, action, body, signal);
  if (status !== 200 || data.ok !== true) throw Error("Invalid QA lab acknowledgement.");
}

/** Acquire all phones together, renew for the whole test and never replay
 * an ambiguous delivery. Cleanup has its own bounded timeout after cancel. */
export async function withLabPhones<T>(
  aliases: readonly string[],
  run: (lease: LabLease) => Promise<T>,
  options: LabOptions = {},
): Promise<T> {
  const names = [...new Set(aliases)].sort();
  if (!names.length || names.length > 16 || !names.every(isVerificationPhoneAlias))
    throw Error("Select 1–16 public test phone aliases.");
  const required = [...new Set(options.requireReady)];
  if (!required.every((alias) => names.includes(alias)))
    throw Error("Reserve each required receiver.");
  const worker = validateWorker(options.worker ?? (await readLabWorker()));
  const requestId = randomUUID();
  let leaseId: string | undefined;
  const lost = new AbortController();
  const live = options.signal ? AbortSignal.any([lost.signal, options.signal]) : lost.signal;
  let renewing: Promise<void> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let result: T;
  let releaseFailed = false;
  try {
    const grant = await claim(worker, names, requestId, options);
    leaseId = grant.leaseId;
    // The broker expires idle leases at 45 seconds. Stop early if the Mac
    // slept or its event loop stalled instead of trusting a delayed timer.
    let validUntil = grant.started + 35000;
    const assertActive = () => {
      live.throwIfAborted();
      if (Date.now() >= validUntil) throw Error("QA lab reservation expired. Start a fresh run.");
    };
    const heartbeat = () => {
      if (renewing || live.aborted) return;
      if (Date.now() >= validUntil) {
        lost.abort(Error("QA lab reservation expired. Start a fresh run."));
        return;
      }
      const started = Date.now();
      renewing = acknowledge(worker, "renew", { leaseId }, live)
        .then(() => {
          assertActive();
          validUntil = started + 35000;
        })
        .catch(() =>
          lost.abort(Error("QA lab reservation lost. Stop and inspect the current run.")),
        )
        .finally(() => {
          renewing = undefined;
        });
    };
    timer = setInterval(heartbeat, 10000);
    timer.unref();
    const consuming = new Set<string>();
    const lease: LabLease = {
      reservationId: requestId,
      assertActive,
      async enter(alias, fill, timeoutMs = 120000) {
        assertActive();
        if (consuming.has(alias)) throw Error("This phone already has a pending delivery.");
        if (!names.includes(alias)) throw Error("This phone was not reserved.");
        if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000)
          throw Error("Use a delivery wait up to two minutes.");
        consuming.add(alias);
        let delivered = false;
        const deadline = AbortSignal.timeout(timeoutMs);
        const signal = AbortSignal.any([live, deadline]);
        try {
          for (;;) {
            await ensure(signal, options.checkpoint);
            assertActive();
            const { status, data } = await post(worker, "consume", { leaseId, alias }, signal);
            if (status === 202 && data.status === "waiting") {
              await poll(signal);
              continue;
            }
            if (status !== 200 || typeof data.code !== "string" || !/^\d{6}$/.test(data.code))
              throw Error("Invalid QA lab delivery.");
            await ensure(signal, options.checkpoint);
            assertActive();
            try {
              delivered = true;
              await fill(data.code);
            } catch {
              await ensure(live, options.checkpoint);
              assertActive();
              throw Error("Could not enter the lab fixture. Inspect the target before retrying.");
            }
            assertActive();
            return;
          }
        } catch (error) {
          live.throwIfAborted();
          if (!delivered && deadline.aborted) throw new LabDeliveryTimeout();
          throw error;
        } finally {
          consuming.delete(alias);
        }
      },
    };
    if (required.length) {
      const phones = await labReceivers(worker, live);
      for (const alias of required)
        if (!phones.some((phone) => phone.alias === alias && phone.ready && phone.busy)) {
          throw Error(
            "Start the QA receiver on " +
              alias +
              " and check its broker connection before retrying.",
          );
        }
    }
    await ensure(live, options.checkpoint);
    assertActive();
    result = await run(lease);
    assertActive();
  } finally {
    lost.abort(Error("QA lab reservation closed."));
    clearInterval(timer);
    await renewing;
    try {
      if (leaseId) await acknowledge(worker, "release", { leaseId });
      else await acknowledge(worker, "cancel", { requestId });
    } catch {
      releaseFailed = true;
    }
  }
  // Preserve an execution error if cleanup also fails. A successful
  // execution must have a confirmed release to count as complete.
  if (releaseFailed)
    throw Error("QA lab could not confirm release. Inspect the worker before retrying.");
  return result;
}
