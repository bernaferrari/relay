import { EventEmitter } from "node:events";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import test from "node:test";
import { loadRedactionPolicy, publish } from "@relay/core";
import { json } from "./http.js";
import { createSseHub } from "./sse.js";

function listen(server: ReturnType<typeof createServer>): Promise<number> {
  return new Promise((resolve, reject) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (typeof address === "object" && address) resolve(address.port);
      else reject(new Error("SSE test server did not bind a port"));
    });
  });
}

function fakeRequest(headers: IncomingMessage["headers"] = {}): IncomingMessage {
  const req = new EventEmitter() as IncomingMessage;
  req.headers = headers;
  return req;
}

function fakeResponse(writeResult = true): {
  res: ServerResponse;
  chunks: string[];
  state: { status?: number; headers?: unknown };
} {
  const chunks: string[] = [];
  const state: { status?: number; headers?: unknown } = {};
  const res = Object.assign(new EventEmitter(), {
    destroyed: false,
    writableEnded: false,
    writeHead(statusCode: number, responseHeaders?: unknown) {
      state.status = statusCode;
      state.headers = responseHeaders;
    },
    write(chunk: string) {
      chunks.push(chunk);
      return writeResult;
    },
    destroy() {
      this.destroyed = true;
    },
    end(chunk?: string) {
      if (chunk !== undefined) chunks.push(chunk);
      this.writableEnded = true;
    },
  });
  return { res: res as unknown as ServerResponse, chunks, state };
}

function captureJsonBody(body: unknown): string {
  const chunks: string[] = [];
  const res = Object.assign(new EventEmitter(), {
    writeHead() {},
    end(chunk?: string) {
      if (chunk !== undefined) chunks.push(chunk);
    },
  }) as unknown as ServerResponse;
  json(res, 200, body);
  return chunks.join("");
}

test("SSE clients that cannot drain are paused and then dropped", async () => {
  const hub = createSseHub({});
  const server = createServer((req, res) => {
    const original = res.write.bind(res);
    let writes = 0;
    res.write = ((chunk: unknown, encoding?: unknown, callback?: unknown) => {
      writes += 1;
      if (writes > 3) {
        if (typeof encoding === "function") encoding();
        else if (typeof callback === "function") callback();
        return false;
      }
      return original(chunk as string, encoding as BufferEncoding, callback as () => void);
    }) as ServerResponse["write"];
    hub.attach(req as IncomingMessage, res);
  });
  const port = await listen(server);
  try {
    const response = await fetch(`http://127.0.0.1:${port}/events`);
    assert.equal(response.ok, true);
    assert.equal(hub.count(), 1);
    for (let index = 0; index < 60; index += 1) {
      publish({ type: "error", at: Date.now(), message: `backpressure-${index}` });
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(hub.count(), 0);
    await response.body?.cancel().catch(() => undefined);
  } finally {
    hub.close();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("backpressure buffers complete events and eviction closes the transport", () => {
  const hub = createSseHub({});
  const req = new EventEmitter() as IncomingMessage;
  req.headers = {};
  const chunks: string[] = [];
  let blocked = false;
  const res = Object.assign(new EventEmitter(), {
    destroyed: false,
    writableEnded: false,
    writeHead() {},
    write(chunk: string) {
      chunks.push(chunk);
      return !blocked;
    },
    destroy() {
      this.destroyed = true;
    },
    end() {
      this.writableEnded = true;
    },
  });
  try {
    hub.attach(req, res as unknown as ServerResponse);
    chunks.length = 0;
    blocked = true;
    publish({ type: "error", at: 1, message: "first" });
    assert.equal(chunks.length, 1);
    assert.match(chunks[0]!, /id: .*\nevent: error\ndata: .*first.*\n\n/);
    publish({ type: "error", at: 2, message: "second" });
    assert.equal(chunks.length, 1);
    blocked = false;
    res.emit("drain");
    assert.equal(chunks.length, 2);
    assert.match(chunks[1]!, /second/);
    blocked = true;
    for (let i = 0; i < 53; i++) publish({ type: "error", at: i, message: "burst" });
    assert.equal(hub.count(), 0);
    assert.equal(res.destroyed, true);
  } finally {
    hub.close();
  }
});

test("SSE frames carry the same redacted payload as an HTTP JSON response", async () => {
  const previousMode = process.env.RELAY_REDACTION_MODE;
  process.env.RELAY_REDACTION_MODE = "on";
  await loadRedactionPolicy();
  const hub = createSseHub({});
  try {
    const req = fakeRequest();
    const client = fakeResponse();
    hub.attach(req, client.res);
    client.chunks.length = 0;

    const privateCanary = "private-canary-value";
    const bearerCanary = "bearer-canary-value";
    const event = publish({
      type: "job.finished",
      at: 10,
      jobId: "job-redaction",
      action: "run",
      ok: false,
      error: `Bearer ${bearerCanary}`,
      durationMs: 3,
      result: {
        resolvedInputs: { login_email: privateCanary },
        sensitiveInputNames: ["login_email"],
        logs: [`signed in as ${privateCanary}`],
        callback: `https://example.test/callback?token=${bearerCanary}`,
      },
    });

    assert.equal(client.chunks.length, 1);
    const frame = client.chunks[0]!;
    assert.equal(frame.includes(privateCanary), false);
    assert.equal(frame.includes(bearerCanary), false);
    const data = frame
      .split("\n")
      .find((line) => line.startsWith("data: "))
      ?.slice("data: ".length);
    assert.ok(data);
    assert.equal(data, captureJsonBody(event));
    const transported = JSON.parse(data) as {
      payload: {
        error: string;
        result: {
          resolvedInputs: { login_email: string };
          callback: string;
        };
      };
    };
    assert.equal(transported.payload.error, "Bearer [REDACTED]");
    assert.equal(transported.payload.result.resolvedInputs.login_email, "[private]");
    assert.equal(transported.payload.result.callback, "https://example.test/callback?[REDACTED]");
  } finally {
    hub.close();
    if (previousMode === undefined) delete process.env.RELAY_REDACTION_MODE;
    else process.env.RELAY_REDACTION_MODE = previousMode;
    await loadRedactionPolicy();
  }
});

test("SSE client cap returns an honest 429 without allocating another client", () => {
  const hub = createSseHub({}, { maxClients: 1 });
  try {
    const first = fakeResponse();
    hub.attach(fakeRequest(), first.res);
    assert.equal(hub.count(), 1);

    const secondReq = fakeRequest();
    const second = fakeResponse();
    hub.attach(secondReq, second.res);

    assert.equal(hub.count(), 1);
    assert.equal(second.state.status, 429);
    assert.equal(secondReq.listenerCount("close"), 0);
    assert.equal(secondReq.listenerCount("error"), 0);
    assert.equal(second.res.listenerCount("close"), 0);
    const headers = second.state.headers as Record<string, unknown>;
    assert.equal(headers["Retry-After"], "1");
    assert.match(second.chunks.join(""), /Too many event stream clients connected \(limit 1\)/);
  } finally {
    hub.close();
  }
});

test("SSE heartbeats are unref'd and do not count as active resources", () => {
  const timeoutsBefore = process
    .getActiveResourcesInfo()
    .filter((resource) => resource === "Timeout").length;
  const hub = createSseHub({});
  try {
    hub.attach(fakeRequest(), fakeResponse().res);
    const timeoutsAfter = process
      .getActiveResourcesInfo()
      .filter((resource) => resource === "Timeout").length;
    assert.equal(timeoutsAfter, timeoutsBefore);
  } finally {
    hub.close();
  }
});

test("SSE disconnect cleanup removes request, response, and drain listeners", () => {
  const hub = createSseHub({});
  try {
    const req = fakeRequest();
    const client = fakeResponse(false);
    let visible = false;
    hub.attach(req, client.res, () => visible);
    visible = true;
    publish({ type: "error", at: 1, message: "blocked" });
    assert.equal(client.res.listenerCount("drain"), 1);
    assert.equal(req.listenerCount("close"), 1);
    assert.equal(req.listenerCount("error"), 1);
    assert.equal(client.res.listenerCount("close"), 1);

    req.emit("close");

    assert.equal(hub.count(), 0);
    assert.equal(req.listenerCount("close"), 0);
    assert.equal(req.listenerCount("error"), 0);
    assert.equal(client.res.listenerCount("close"), 0);
    assert.equal(client.res.listenerCount("drain"), 0);
    assert.equal(client.res.destroyed, true);
  } finally {
    hub.close();
  }
});

test("reconnect drains a history larger than the live queue before new events", () => {
  const hub = createSseHub({});
  try {
    const cursor = publish({ type: "error", at: 1, message: "start" }).sequence;
    for (let i = 0; i < 100; i++) publish({ type: "error", at: i + 2, message: `history-${i}` });
    const client = fakeResponse(false);
    hub.attach(fakeRequest({ "last-event-id": String(cursor) }), client.res);
    assert.equal(hub.count(), 1);
    publish({ type: "error", at: 200, message: "new event" });
    for (let i = 0; i <= 100; i++) client.res.emit("drain");
    assert.equal(client.chunks.length, 102);
    assert.match(client.chunks[1]!, /history-0/);
    assert.match(client.chunks.at(-2)!, /history-99/);
    assert.match(client.chunks.at(-1)!, /new event/);
    assert.equal(client.res.destroyed, false);
  } finally {
    hub.close();
  }
});
