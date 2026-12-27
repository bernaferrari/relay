import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";

const nonce = () => randomBytes(32).toString("hex");

// A single-use device authorization. The desktop can poll with its own code,
// but only the browser has the test account's approval cookie.
export async function startIdentityService() {
  const session = nonce();
  const device = nonce();
  const grant = nonce();
  const desktop = (await readFile(new URL("./desktop.html", import.meta.url), "utf8"))
    .replace("{{grant}}", grant)
    .replace("{{device}}", device);
  let approved = false;
  let desktopSession: string | undefined;
  const server = createServer((req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    if (req.url === `/desktop/${device}`) {
      return res.end(desktop);
    }
    if (req.url === `/status/${device}` && !desktopSession) {
      if (!approved) return res.writeHead(202).end();
      desktopSession = nonce();
      res.setHeader(
        "Set-Cookie",
        `desktop=${desktopSession}; HttpOnly; SameSite=Strict; Path=/messages`,
      );
      return res.end("Welcome, Relay QA");
    }
    if (req.url === "/messages" && req.method === "POST") {
      if (!desktopSession || req.headers.cookie !== `desktop=${desktopSession}`) {
        return res.writeHead(401).end();
      }
      let message = "";
      req.setEncoding("utf8");
      req.on("data", (chunk: string) => {
        if (message.length <= 120) message += chunk;
      });
      req.on("end", () => {
        if (!message || message.length > 120) return res.writeHead(400).end();
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        res.end("Received " + message);
      });
      return;
    }
    if (req.url === `/approve/${grant}` && !approved && req.headers.cookie === `qa=${session}`) {
      if (req.method === "GET") {
        return res.end('<form method="POST"><button>Continue as Relay QA</button></form>');
      }
      if (req.method === "POST") {
        approved = true;
        return res.end("<h1>Desktop connected</h1>");
      }
    }
    res.statusCode = 403;
    res.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP port.");
  const origin = `http://127.0.0.1:${address.port}`;
  return {
    origin,
    desktopUrl: `${origin}/desktop/${device}`,
    session: () => ({ origin, name: "qa", value: session }),
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}
