import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { compileBrowserEnvironment } from "@relay/protocol";
import { labStatus } from "@relay/qa-lab";
import { startLabBroker } from "@relay/qa-lab/broker";
import { closeBrowserHostPool } from "../browser/browser-host-pool.js";
import { closeBrowserTarget } from "../browser/browser-target.js";
import { resetDurableWorkerAssignmentStoreForTests } from "../durable/durable-worker-assignments.js";
import { runWithOperationContext } from "../execution/operation-context.js";
import { validateRecipeSteps } from "../recipe/recipe-validation.js";
import type { Recipe } from "../recipe/recipes.js";
import { deleteTarget, saveBrowserTarget } from "../target/targets.js";
import {
  runWithTargetSupervisorStore,
  TargetSupervisorStore,
} from "../target/target-supervisor-store.js";
import { enqueueJob, waitForJobCompletion } from "./session.js";

const checkpoint = {
  kind: "pause",
  message: "Verify the staged account.",
  reason: "verification",
  verificationPhone: "lab-west",
  labSms: { fieldLabel: "Test code", submitLabel: "Confirm sign-in" },
  timeoutMs: 4000,
  verifyAfter: { target: { label: "Account home" }, condition: "visible", timeoutMs: 1800 },
} as const;

test("an automated checkpoint requires public labels, an alias and a different positive proof", () => {
  const [saved] = validateRecipeSteps([checkpoint]);
  assert.equal(saved?.kind, "pause");
  assert.deepEqual(saved.kind === "pause" && saved.labSms, checkpoint.labSms);
  for (const invalid of [
    { verificationPhone: undefined },
    { labSms: { fieldLabel: "" } },
    { labSms: { fieldLabel: "Test code", code: "123456" } },
    { verifyAfter: { target: { label: "Test code" } } },
    { optional: true },
  ])
    assert.throws(() => validateRecipeSteps([{ ...checkpoint, ...invalid }]), /phone alias/);
});

test(
  "a saved job holds the phone before requesting an SMS and enters the fixture in a real browser",
  { timeout: 60000 },
  async (t) => {
    const chrome =
      process.env.RELAY_TEST_CHROME_PATH ??
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    try {
      await access(chrome);
    } catch {
      return t.skip("Google Chrome is not installed");
    }
    const root = await mkdtemp(join(tmpdir(), "relay-lab-signin-"));
    const previous = {
      RELAY_STATE_DIR: process.env.RELAY_STATE_DIR,
      RELAY_WORKSPACE_ROOT: process.env.RELAY_WORKSPACE_ROOT,
      RELAY_QA_LAB_WORKER: process.env.RELAY_QA_LAB_WORKER,
    };
    process.env.RELAY_STATE_DIR = root;
    process.env.RELAY_WORKSPACE_ROOT = root;
    delete process.env.RELAY_QA_LAB_WORKER;
    resetDurableWorkerAssignmentStoreForTests();
    const alias = checkpoint.verificationPhone;
    const backendToken = randomUUID();
    const receiver = randomUUID();
    const token = randomUUID();
    const broker = await startLabBroker({
      database: join(root, "lab.sqlite"),
      host: "127.0.0.1",
      port: 0,
      backendToken,
      receivers: { [alias]: { appHash: "SampleHash1", token: receiver } },
      workerTokens: [token],
    });
    const worker = { url: "http://127.0.0.1:" + broker.port, token };
    const call = async (role: string, path: string, body: object) => {
      const response = await fetch(worker.url + "/v1/" + path, {
        method: "POST",
        headers: { authorization: "Bearer " + role, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      assert.equal(response.status, 200);
      return response.json() as Promise<{ message: string; code: string; reservationId: string }>;
    };
    let pages = 0,
      requests = 0,
      submits = 0;
    let mode: "pass" | "reject" | "duplicate" = "pass";
    let expected = "";
    let failed = false;
    const serve = async (req: IncomingMessage, res: ServerResponse) => {
      if (req.url === "/send" && req.method === "POST") {
        requests++;
        const { reservationId } = await call(backendToken, "reservation", { alias });
        const challenge = await call(backendToken, "challenge", {
          alias,
          reservationId,
          requestId: randomUUID(),
        });
        expected = challenge.code;
        // Only this synthetic delivery is simulated. The test page receives
        // no value until the worker enters it via the Relay driver.
        await call(receiver, "receipt", { alias, nonce: challenge.message.split(" ")[4] });
        res.end("requested");
      } else if (req.url === "/check" && req.method === "POST") {
        submits++;
        let submitted = "";
        for await (const chunk of req) submitted += chunk;
        const match = expected.length === 6 && submitted === expected;
        res.writeHead(match && mode === "pass" ? 200 : 403).end();
      } else if (req.url === "/") {
        pages++;
        res.setHeader("content-type", "text/html");
        res.end(`<button id="send">Send test SMS</button>
        <section hidden id="entry">
          <input aria-label="Test code" id="fixture" type="password" />
          ${mode === "duplicate" ? '<input aria-label="Test code"/>' : ""}
          <button id="submit">Confirm sign-in</button>
        </section><script>
        send.onclick=async()=>{if((await fetch("/send",{method:"POST"})).ok)entry.hidden=false;};
        submit.onclick=async()=>{if((await fetch("/check",{method:"POST",body:fixture.value})).ok)document.body.innerHTML='<button>Account home</button>';};
        </script>`);
      } else res.writeHead(404).end();
    };
    const server = createServer(
      (req, res) =>
        void serve(req, res).catch(() => {
          failed = true;
          res.writeHead(500).end();
        }),
    );
    const supervisor = new TargetSupervisorStore(":memory:");
    t.after(async () => {
      supervisor.close();
      await closeBrowserHostPool();
      server.closeAllConnections();
      server.close();
      await broker.close();
      resetDurableWorkerAssignmentStoreForTests();
      for (const [key, value] of Object.entries(previous))
        if (value !== undefined) process.env[key] = value;
        else delete process.env[key];
      await rm(root, { recursive: true, force: true });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const startUrl = "http://127.0.0.1:" + address.port + "/";
    const environment = compileBrowserEnvironment({ viewport: { width: 900, height: 600 } });
    const recipe: Recipe = {
      id: "lab-sign-in",
      title: "Lab sign-in",
      source: "custom",
      createdAt: 1,
      updatedAt: 1,
      steps: validateRecipeSteps([{ kind: "tap", target: { label: "Send test SMS" } }, checkpoint]),
    };
    async function run(ready = true) {
      const target = await saveBrowserTarget({
        startUrl,
        name: "Lab sign-in",
        executablePath: chrome,
        environment,
        headless: true,
      });
      try {
        if (ready) await call(receiver, "ready", { alias });
        const requestId = randomUUID();
        const job = runWithTargetSupervisorStore(supervisor, () =>
          runWithOperationContext(
            {
              schemaVersion: 1,
              actorId: "human:qa",
              actorKind: "human",
              projectId: "default",
              organizationId: "lab",
              operationId: "job.start",
              requestId,
              idempotencyKey: requestId,
              issuedAt: Date.now(),
            },
            () =>
              enqueueJob({
                recipe: recipe.id,
                recipeSnapshot: recipe,
                recipeGraph: { [recipe.id]: recipe },
                ownerId: "human:qa",
                projectId: "default",
                targetKind: "browser",
                browserTargetId: target.id,
                browserCaseProfile: environment,
                evidencePolicy: { schemaVersion: 1, mode: "full", sensitive: {} },
              }),
          ),
        );
        await waitForJobCompletion(job.id);
        assert.equal(failed, false);
        assert.equal(job.waitingFor, undefined);
        const saved = JSON.stringify([job.artifacts, job.logs, job.error]);
        assert.ok(!saved.includes(token));
        if (expected)
          assert.ok(
            !new RegExp("(?<!\\d)" + expected + "(?!\\d)").test(saved),
            "fixture should never enter evidence",
          );
        assert.deepEqual(await labStatus(worker), { active: 0, queued: 0, pending: 0 });
        return job;
      } finally {
        await closeBrowserTarget(target.id, { mode: "proof" }).catch(() => {});
        await deleteTarget(target.id);
      }
    }
    assert.match((await run(false)).error ?? "", /RELAY_QA_LAB_WORKER/);
    assert.equal(pages, 0);
    process.env.RELAY_QA_LAB_WORKER = join(root, "worker.json");
    await writeFile(process.env.RELAY_QA_LAB_WORKER, JSON.stringify(worker), { mode: 0o600 });
    assert.match((await run(false)).error ?? "", /Start the QA receiver/);
    assert.equal(pages, 0);
    const success = await run();
    assert.equal(success.status, "ok", success.error);
    assert.ok(success.artifacts.some((a) => a.kind === "lab-sms-verified"));
    assert.equal(submits, 1);
    mode = "reject";
    const rejected = await run();
    assert.equal(rejected.status, "error");
    assert.match(rejected.error ?? "", /signed-in/);
    assert.equal(submits, 2);
    mode = "duplicate";
    const duplicate = await run();
    assert.equal(duplicate.status, "error");
    assert.equal(requests, 3);
    assert.equal(submits, 2);
  },
);
