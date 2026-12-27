import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type RequestListener } from "node:http";
import { test, type TestContext } from "node:test";
import { approveBrowserSignIn } from "../src/browser-sign-in.js";

async function serve(t: TestContext, handler: RequestListener) {
  const server = createServer(handler);
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  return `http://127.0.0.1:${address.port}`;
}

function approve(origin: string) {
  return approveBrowserSignIn({
    origin,
    handoffUrl: `${origin}/sign-in?code=private-grant`,
    session: () => ({ origin, name: "qa", value: "private-cookie" }),
    approveButton: "Continue as Relay QA",
    confirmationText: "Connected",
    timeoutMs: 5_000,
  });
}

test("the session stays on the pinned port across subresources and redirects", async (t) => {
  let otherRequests = 0;
  const other = await serve(t, (_, res) => {
    otherRequests++;
    res.end();
  });
  const origin = await serve(t, (req, res) => {
    if (req.headers.cookie !== "qa=private-cookie") {
      res.writeHead(401).end();
    } else if (req.url === "/redirect") {
      res.writeHead(302, { location: other }).end();
    } else if (req.method === "POST") {
      res.end("<p>Connected</p>");
    } else {
      res.setHeader("Content-Type", "text/html");
      res.end(`
        <img src="${other}/image">
        <img src="/redirect">
        <form method="POST"><button>Continue as Relay QA</button></form>
      `);
    }
  });
  await approve(origin);
  assert.equal(otherRequests, 0);
});

test("an expired account is blocked and a broken approval page fails without leaking a URL", async (t) => {
  let status = 401;
  const origin = await serve(t, (_, res) => res.writeHead(status).end());
  await assert.rejects(approve(origin), { code: "AUTH_CREDENTIAL_UNAVAILABLE" });
  status = 500;
  await assert.rejects(approve(origin), (error: Error) => {
    assert.match(error.message, /Browser sign-in failed/);
    assert.doesNotMatch(String(error.stack), /private-grant|private-cookie/);
    return true;
  });
});
