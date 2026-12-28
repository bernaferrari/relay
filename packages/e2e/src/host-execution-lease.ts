import { setTimeout as sleep } from "node:timers/promises";
import type { Receipt } from "./fleet-report.js";
import type { HostCall } from "./host-http.js";
import { ensureHost, HostError, type HostTicket, workerLeaseMs } from "./host-model.js";

// Never let an unavailable proxy turn a denied or invalid lease into a retry.
export function interruptedTransport(error: unknown) {
  return error instanceof HostError && [502, 503, 504].includes(error.status);
}

export function leaseTime() {
  return { wall: Date.now(), monotonic: performance.now() };
}
type Timestamp = ReturnType<typeof leaseTime>;

const localBudget = workerLeaseMs - 10000;
const heartbeatMs = 10000;

// A clock correction cannot extend a lease. The wall clock also covers sleep
// on systems where monotonic time stops while the computer is suspended.
export function remainingLease(start: Timestamp, now: Timestamp, deadline: number) {
  const elapsed = Math.max(0, now.wall - start.wall, now.monotonic - start.monotonic);
  return Math.min(localBudget, deadline - start.wall) - elapsed;
}

/** The only retriable actions after a reservation are a heartbeat for this
 * exact grant and delivery of the same sealed evidence. Never replay launch.
 * Serialize phase changes with renewals so that a stale reply cannot extend
 * a newer grant, or turn an already completed shard back into live work. */
export function watchAssignment(
  call: HostCall,
  grant: HostTicket & { session: string },
  signal: AbortSignal,
  started: Timestamp,
  deadline: number,
  retrying: () => void,
) {
  const lost = new AbortController();
  const live = AbortSignal.any([signal, lost.signal]);
  const steadyDeadline = started.monotonic + (deadline - started.wall);
  let last = started;
  let phase: "reserved" | "launching" | "running" | "publishing" = "reserved";
  let renewing: Promise<void> | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;

  function expire() {
    const now = leaseTime();
    if (now.monotonic >= steadyDeadline || remainingLease(last, now, deadline) <= 0)
      lost.abort(Error("Coordinator lease expired. Inspect the assignment before resuming."));
  }
  function check() {
    expire();
    live.throwIfAborted();
  }
  const watchdog = setInterval(expire, 250);
  watchdog.unref();

  async function retry<T>(request: (sent: Timestamp) => Promise<T>) {
    for (let attempt = 0; ; attempt++) {
      check();
      try {
        const result = await request(leaseTime());
        check();
        return result;
      } catch (error) {
        check();
        if (!interruptedTransport(error)) throw error;
        if (attempt === 0) retrying();
        const backoff = 250 * 2 ** Math.min(3, attempt);
        await sleep(backoff, undefined, { signal: live });
      }
    }
  }

  function renew() {
    if (renewing) return renewing;
    const expected = phase;
    renewing = retry(async (sent) => {
      const result = await call<{ state: string }>({ action: "renew", ...grant }, live);
      ensureHost(result.state === expected, "Assignment is no longer live.", 409);
      return sent;
    })
      .then((sent) => {
        check();
        last = sent;
        check();
      })
      .catch(() => lost.abort(Error("Coordinator lease lost. Check the run before restarting.")))
      .finally(() => {
        renewing = undefined;
      });
    return renewing;
  }

  function startHeartbeat() {
    heartbeat = setInterval(() => void renew(), heartbeatMs);
    heartbeat.unref();
  }

  return {
    signal: live,
    async accept(replayed: boolean) {
      check();
      // A repeated poll may recover an older reservation with very little
      // time left. Prove ownership first, before loading any project code.
      if (replayed) await renew();
      check();
      startHeartbeat();
    },
    async begin() {
      clearInterval(heartbeat);
      await renewing;
      check();
      ensureHost(phase === "reserved", "Launch permission is single use.", 409);
      phase = "launching";
      const sent = leaseTime();
      const result = await call<{ state: string }>({ action: "begin", ...grant }, live);
      check();
      ensureHost(result.state === "running", "Launch not approved.", 409);
      last = sent;
      check();
      phase = "running";
      startHeartbeat();
    },
    async finish(receipt: Receipt, report: Buffer) {
      clearInterval(heartbeat);
      await renewing;
      check();
      ensureHost(phase === "running", "Launch was not confirmed.", 409);
      await renew();
      check();
      phase = "publishing";
      const request = {
        action: "finish" as const,
        ...grant,
        receipt,
        report: report.toString("base64"),
      };
      const { state } = await retry(() => call<{ state: string }>(request, live));
      ensureHost(
        state === "passed" || state === "failed",
        "Evidence blocked. Inspect this run.",
        409,
      );
      return state;
    },
    async stop() {
      clearInterval(heartbeat);
      clearInterval(watchdog);
      lost.abort();
      await renewing;
    },
  };
}
