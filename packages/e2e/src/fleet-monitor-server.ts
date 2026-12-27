import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { monitorSnapshot, type MonitorSource } from "./fleet-monitor.js";
import { monitorPage } from "./fleet-monitor-view.js";
import type { Suite } from "./suite.js";

/** Only the CLI chooses a folder. No remote binding, project execution or file serving. */
export async function startMonitor(source?: MonitorSource, preset?: Suite) {
  const prefix = "/" + randomUUID() + "/";
  const page = monitorPage(null, Boolean(source), preset);
  let host = "";
  let cache: Promise<string> | undefined;
  let expires = 0;
  async function snapshot(source: MonitorSource) {
    if (!cache || Date.now() >= expires) {
      expires = Infinity;
      cache = monitorSnapshot(source)
        .then((data) => JSON.stringify(data))
        .finally(() => {
          expires = Date.now() + 1500;
        });
    }
    return cache;
  }
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    const origin = req.headers.origin;
    if (
      req.method !== "GET" ||
      req.headers.host !== host ||
      (origin && origin !== "http://" + host)
    ) {
      res.writeHead(403).end();
      return;
    }
    if (req.url === prefix) {
      res.writeHead(200, { "Content-Type": "text/html; charset=UTF-8" }).end(page);
    } else if (source && req.url === prefix + "snapshot") {
      try {
        const result = await snapshot(source);
        res.writeHead(200, { "Content-Type": "application/json" }).end(result);
      } catch {
        res.writeHead(503).end();
      }
    } else res.writeHead(404).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Unable to bind local monitor");
  host = "127.0.0.1:" + address.port;
  return { server, url: "http://" + host + prefix };
}
