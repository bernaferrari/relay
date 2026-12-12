import type http from "node:http";
import {
  envelopeEvent,
  eventsAfter,
  getJob,
  now,
  redactPrivateValue,
  redactedEventForTransport,
  subscribe,
  type DeviceEvent,
} from "@relay/core";

const MAX_PENDING_EVENTS = 50;
const HEARTBEAT_MS = 15_000;
export const MAX_SSE_CLIENTS = 64;

type Client = {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  heartbeat: NodeJS.Timeout;
  visible: (event: DeviceEvent) => boolean;
  paused: boolean;
  replay: DeviceEvent[];
  pending: DeviceEvent[];
  closed: boolean;
  cleanup: () => void;
  onDrain?: () => void;
};

type SseHubOptions = {
  maxClients?: number;
};

export function createSseHub(
  headers: Record<string, string>,
  options: SseHubOptions = {},
): {
  attach: (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    visible?: (event: DeviceEvent) => boolean,
  ) => void;
  count: () => number;
  close: () => void;
} {
  const clients = new Set<Client>();
  const maxClients = options.maxClients ?? MAX_SSE_CLIENTS;
  if (!Number.isInteger(maxClients) || maxClients < 1) {
    throw new TypeError("SSE client limit must be a positive integer");
  }

  const release = (client: Client) => {
    if (client.closed) return;
    client.closed = true;
    clearInterval(client.heartbeat);
    client.req.off("close", client.cleanup);
    client.req.off("error", client.cleanup);
    client.res.off("close", client.cleanup);
    if (client.onDrain) client.res.off("drain", client.onDrain);
    client.replay.length = 0;
    client.pending.length = 0;
    clients.delete(client);
  };

  const drop = (client: Client) => {
    release(client);
    if (!client.res.destroyed) client.res.destroy();
  };

  /** Detached job events do not carry the input metadata that lets HTTP scrub
   * exact private values from a whole job object. Recover the same secret set
   * from the process-local job registry before applying the transport copy. */
  const redactJobScopedPrivateInputs = (event: DeviceEvent): DeviceEvent => {
    const jobId =
      "jobId" in event.payload && typeof event.payload.jobId === "string"
        ? event.payload.jobId
        : undefined;
    const job = jobId ? getJob(jobId) : undefined;
    if (!job || !job.sensitiveInputNames?.length) return event;
    return redactPrivateValue(event, job.resolvedInputs, job.sensitiveInputNames);
  };

  const write = (client: Client, event: DeviceEvent) => {
    if (client.closed) return;
    if (client.res.destroyed || client.res.writableEnded) {
      drop(client);
      return;
    }
    if (client.paused) {
      client.pending.push(event);
      if (client.pending.length > MAX_PENDING_EVENTS) drop(client);
      return;
    }
    try {
      const redacted = redactedEventForTransport(redactJobScopedPrivateInputs(event));
      const ok = client.res.write(
        `id: ${event.sequence}\nevent: ${event.payload.type}\ndata: ${JSON.stringify(redacted)}\n\n`,
      );
      if (ok) return;
      client.paused = true;
      const onDrain = () => {
        client.onDrain = undefined;
        if (client.closed) return;
        client.paused = false;
        flush(client);
      };
      client.onDrain = onDrain;
      client.res.once("drain", onDrain);
    } catch {
      drop(client);
    }
  };
  // History is already bounded by eventsAfter. Feed it at the socket’s pace
  // before new events, so a large reconnect never exhausts the live queue.
  function flush(client: Client) {
    while (!client.paused && !client.closed) {
      const event = client.replay.shift() ?? client.pending.shift();
      if (!event) return;
      write(client, event);
    }
  }
  const unsubscribe = subscribe((event) => {
    for (const client of clients) {
      if (client.closed || !client.visible(event)) continue;
      write(client, event);
    }
  });

  const rejectAtCapacity = (res: http.ServerResponse) => {
    const body = JSON.stringify({
      error: `Too many event stream clients connected (limit ${maxClients})`,
    });
    res.writeHead(429, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": Buffer.byteLength(body),
      "Retry-After": "1",
      ...headers,
    });
    res.end(body);
  };

  return {
    attach(req, res, visible = () => true) {
      if (clients.size >= maxClients) {
        rejectAtCapacity(res);
        return;
      }
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        ...headers,
      });
      res.write(`: connected ${now()}\n\n`);
      const headerCursor = Array.isArray(req.headers["last-event-id"])
        ? req.headers["last-event-id"][0]
        : req.headers["last-event-id"];
      const requestedAfter = Number(headerCursor ?? 0);
      const replay = eventsAfter(Number.isFinite(requestedAfter) ? requestedAfter : 0);
      const client: Client = {
        req,
        res,
        visible,
        paused: false,
        replay: replay.events.filter(visible),
        pending: [],
        closed: false,
        cleanup: () => undefined,
        heartbeat: setInterval(() => {
          if (client.closed || client.paused || res.destroyed || res.writableEnded) return;
          try {
            res.write(`: ping ${now()}\n\n`);
          } catch {
            drop(client);
          }
        }, HEARTBEAT_MS),
      };
      client.cleanup = () => drop(client);
      client.heartbeat.unref();
      clients.add(client);
      req.on("close", client.cleanup);
      req.on("error", client.cleanup);
      res.on("close", client.cleanup);

      if (replay.gap) {
        client.replay.push(
          envelopeEvent({
            type: "stream.gap",
            at: now(),
            requestedAfter,
            oldestAvailable: replay.oldestAvailable,
            latestAvailable: replay.latestAvailable,
            requiresRefresh: true as const,
          }),
        );
      }
      flush(client);
    },
    count: () => clients.size,
    close() {
      unsubscribe();
      for (const client of [...clients]) {
        release(client);
        try {
          if (!client.res.writableEnded && !client.res.destroyed) client.res.end();
        } catch {
          if (!client.res.destroyed) client.res.destroy();
        }
      }
      clients.clear();
    },
  };
}
