import assert from "node:assert/strict";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { compileBrowserEnvironment } from "@relay/protocol";
import { closeBrowserHostPool } from "./browser-host-pool.js";
import { captureBrowserProofEvidence } from "./browser-proof-evidence-runtime.js";
import { browserProofRuntimeForTarget } from "./browser-proof-runtime.js";
import {
  browserProofSessionForTarget,
  closeBrowserTarget,
  getBrowserDevice,
} from "./browser-target.js";
import { deleteTarget, saveBrowserTarget } from "../target/targets.js";

const CHROME =
  process.env.RELAY_TEST_CHROME_PATH ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") reject(new Error("fixture did not bind"));
      else resolve(address.port);
    });
  });
}

function close(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

test("browser network stubs install before navigation, fulfill deterministically, and preserve passthrough", async (t) => {
  try {
    await access(CHROME);
  } catch {
    t.skip("Google Chrome is not installed");
    return;
  }
  const root = await mkdtemp(join(tmpdir(), "relay-network-stubs-"));
  const previousRoot = process.env.RELAY_WORKSPACE_ROOT;
  process.env.RELAY_WORKSPACE_ROOT = root;
  const hits = new Map<string, number>();
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://fixture");
    const key = `${request.method ?? "GET"} ${url.pathname}`;
    hits.set(key, (hits.get(key) ?? 0) + 1);
    response.setHeader("content-type", "application/json");
    if (url.pathname === "/") {
      response.setHeader("content-type", "text/html");
      response.end(`<!doctype html><html><body><script>
        fetch('/api/initial').then(async (response) => {
          document.body.dataset.initialStatus = String(response.status);
          document.body.dataset.initial = JSON.stringify(await response.json());
        });
      </script>fixture</body></html>`);
      return;
    }
    response.end(JSON.stringify({ real: true, path: url.pathname, method: request.method }));
  });
  const port = await listen(server);
  let targetId: string | undefined;
  try {
    const environment = compileBrowserEnvironment({ viewport: { width: 800, height: 600 } });
    const target = await saveBrowserTarget({
      name: "Network stub fixture",
      startUrl: `http://127.0.0.1:${port}/`,
      executablePath: CHROME,
      headless: true,
      environment,
    });
    targetId = target.id;
    await getBrowserDevice(target.id, {
      mode: "proof",
      headless: true,
      profile: environment,
      recordVideo: false,
      networkStubs: [
        { url: "**/api/initial", json: { items: [] } },
        { url: `http://127.0.0.1:${port}/api/exact`, json: { exact: true } },
        { url: "**/api/error", status: 500, json: { error: "backend_unavailable" } },
        { url: "**/api/slow", delayMs: 180, json: { slow: true } },
        { url: "**/api/precedence", json: { rule: "first" } },
        { url: "**precedence", json: { rule: "second" } },
        { url: "**/api/method", method: "GET", json: { method: "get-stub" } },
        { url: "**/api/method", json: { method: "fallback" } },
      ],
    });
    const session = await browserProofSessionForTarget(target.id);
    await session.page.waitForFunction(
      () => document.body.dataset.initial === '{"items":[]}',
      undefined,
      { timeout: 3_000 },
    );
    assert.equal(hits.get("GET /api/initial") ?? 0, 0, "initial navigation request was stubbed");

    const responses = (await session.page.evaluate(`(async () => {
      const json = async (input, init) => {
        const response = await fetch(input, init);
        return { status: response.status, body: await response.json() };
      };
      const slowStart = performance.now();
      const slow = await json("/api/slow");
      const slowElapsedMs = performance.now() - slowStart;
      return {
        error: await json("/api/error"),
        slow,
        slowElapsedMs,
        exact: await json("/api/exact"),
        precedence: await json("/api/precedence"),
        passthrough: await json("/api/passthrough"),
        methodPost: await json("/api/method", { method: "POST" }),
        postOnly: await json("/api/post-only", { method: "POST" }),
      };
    })()`)) as {
      error: { status: number; body: Record<string, unknown> };
      slow: { status: number; body: Record<string, unknown> };
      slowElapsedMs: number;
      exact: { status: number; body: Record<string, unknown> };
      precedence: { status: number; body: Record<string, unknown> };
      passthrough: { status: number; body: Record<string, unknown> };
      methodPost: { status: number; body: Record<string, unknown> };
      postOnly: { status: number; body: Record<string, unknown> };
    };
    assert.deepEqual(responses.error, {
      status: 500,
      body: { error: "backend_unavailable" },
    });
    assert.deepEqual(responses.slow.body, { slow: true });
    assert.ok(
      responses.slowElapsedMs >= 150,
      `delayed stub responded too quickly (${responses.slowElapsedMs}ms)`,
    );
    assert.deepEqual(responses.exact.body, { exact: true });
    assert.deepEqual(responses.precedence.body, { rule: "first" });
    assert.equal(responses.passthrough.body.real, true);
    assert.deepEqual(responses.methodPost.body, { method: "fallback" });
    assert.equal(responses.postOnly.body.real, true);
    assert.equal(hits.get("GET /api/passthrough"), 1);
    assert.equal(hits.get("POST /api/method") ?? 0, 0);
    assert.equal(hits.get("POST /api/post-only"), 1);
    assert.equal(hits.get("GET /api/precedence") ?? 0, 0);

    const runtime = await browserProofRuntimeForTarget(target.id);
    assert.deepEqual(
      runtime.networkStubs.map((stub) => stub.fired),
      [1, 1, 1, 1, 1, 0, 0, 1],
    );

    const runDir = join(root, "run");
    await captureBrowserProofEvidence({
      targetId: target.id,
      runId: "network-stub-run",
      targetProfileId: "network-stub-profile",
      sourceSha: "a".repeat(40),
      artifactDigest: `sha256:${"b".repeat(64)}`,
      environment,
      runDir,
      evidencePolicy: {
        schemaVersion: 1,
        sensitive: {},
        redaction: { enabled: false, source: "workspace", locked: false },
      },
      runtime,
    });
    const network = JSON.parse(await readFile(join(runDir, "browser/network.json"), "utf8")) as {
      stubs: Array<{ url: string; fired: number; invocations: Array<{ url: string }> }>;
    };
    const initial = network.stubs.find((stub) => stub.url === "**/api/initial");
    assert.equal(initial?.fired, 1);
    assert.match(initial?.invocations[0]?.url ?? "", /\/api\/initial$/u);
  } finally {
    if (targetId) {
      await closeBrowserTarget(targetId).catch(() => undefined);
      await deleteTarget(targetId).catch(() => undefined);
    }
    await closeBrowserTarget().catch(() => undefined);
    await closeBrowserHostPool().catch(() => undefined);
    await close(server);
    await rm(root, { recursive: true, force: true });
    if (previousRoot === undefined) delete process.env.RELAY_WORKSPACE_ROOT;
    else process.env.RELAY_WORKSPACE_ROOT = previousRoot;
  }
});
