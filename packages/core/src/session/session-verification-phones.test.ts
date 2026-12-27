import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { Device } from "../device/device.js";
import { clearControl, requestResume, runWithJobControl } from "../execution/control.js";
import { runWithOperationContext } from "../execution/operation-context.js";
import {
  durableWorkerAssignmentStore,
  resetDurableWorkerAssignmentStoreForTests,
} from "../durable/durable-worker-assignments.js";
import { runPauseStep } from "../recipe/recipe-runner-pause.js";
import { validateRecipeSteps } from "../recipe/recipe-validation.js";
import type { Recipe, RecipeStep } from "../recipe/recipes.js";
import { runVideoAllowed } from "../run/run-video-policy.js";
import { startRunEvidence } from "../run/run-evidence.js";
import { scheduledSessionJob } from "./session-batch-admission.js";
import { claimDurableSessionJob } from "./session-durable-worker.js";
import {
  automaticEvidencePhases,
  automaticFailureEvidenceAllowed,
} from "./session-evidence-phases.js";
import { prepareJobBatch, resumeJob } from "./session.js";

const checkpoint = {
  kind: "pause",
  reason: "verification",
  verificationPhone: "lab-west",
  timeoutMs: 5000,
  message: "Complete sign-in in the app.",
  verifyAfter: { target: { label: "Account home" }, condition: "visible" },
} as const;
function recipe(id: string, steps: RecipeStep[]): Recipe {
  return { id, steps, source: "custom", title: id, createdAt: 1, updatedAt: 1 };
}

async function fixture(t: TestContext) {
  const parent = process.env.RELAY_STATE_DIR;
  const root = await mkdtemp(join(tmpdir(), "relay-phone-test-"));
  process.env.RELAY_STATE_DIR = root;
  resetDurableWorkerAssignmentStoreForTests();
  const shared = recipe("sign-in", [checkpoint, checkpoint]);
  const main = recipe("account", [{ kind: "module", recipeId: shared.id }]);
  const batch = runWithOperationContext(
    {
      schemaVersion: 1,
      actorId: "qa",
      actorKind: "human",
      organizationId: "example",
      projectId: "mobile",
      operationId: "job.start",
      requestId: "phone-test",
      idempotencyKey: "phone-test",
      issuedAt: 1,
    },
    () =>
      prepareJobBatch([
        {
          input: {
            projectId: "mobile",
            targetKind: "device",
            platform: "android",
            serial: "qa-primary",
            recipe: main.id,
            recipeSnapshot: main,
            recipeGraph: { [main.id]: main, [shared.id]: shared },
            evidencePolicy: { schemaVersion: 1, mode: "full", sensitive: {} },
          },
        },
      ]),
  );
  const [job] = batch.activate();
  assert.ok(job);
  const store = durableWorkerAssignmentStore();
  const workerInstanceId = claimDurableSessionJob(job);
  t.after(() => {
    clearControl(job.id);
    store.finish({ id: job.id, workerInstanceId, status: "cancelled" });
    batch.rollback();
  });
  job.status = "running";
  t.after(async () => {
    resetDurableWorkerAssignmentStoreForTests();
    if (parent === undefined) delete process.env.RELAY_STATE_DIR;
    else process.env.RELAY_STATE_DIR = parent;
    await rm(root, { recursive: true, force: true });
  });
  return { job, store };
}

test("a shared verification phone is reserved before sign-in and held through actual job resume", async (t) => {
  const { job, store } = await fixture(t);
  const work = scheduledSessionJob({ job, run: async () => {} });
  assert.deepEqual(work.exclusiveResources, ["verification-phone:lab-west"]);
  assert.deepEqual(store.get(job.id)?.lane.exclusiveResources, work.exclusiveResources);
  const checks: RecipeStep[] = [];
  const pending = runWithJobControl(job.id, () =>
    runPauseStep({} as Device, checkpoint, { job, log: () => {} }, async (_, step) => {
      checks.push(step);
    }),
  );
  try {
    assert.equal(job.waitingFor?.verificationPhone, "lab-west");
    assert.equal(store.get(job.id)?.status, "paused");
    assert.deepEqual(checks, []);
    await resumeJob(job.id);
    await pending;
    assert.equal(job.waitingFor, undefined);
    assert.equal(store.get(job.id)?.status, "running");
    assert.deepEqual(checks, [{ kind: "expect", ...checkpoint.verifyAfter }]);
    assert.equal(job.artifacts.at(-1)?.kind, "human-intervention-verified");
  } finally {
    requestResume(job.id);
    await pending.catch(() => {});
  }
});

test("a phone checkpoint refuses an unreserved receiver and requires a positive sign-in check", async (t) => {
  const { job } = await fixture(t);
  await assert.rejects(
    runPauseStep(
      {} as Device,
      { ...checkpoint, verificationPhone: "lab-other" },
      { job, log: () => {} },
      async () => assert.fail(),
    ),
    /not reserved/,
  );
  assert.equal(job.status, "running");
  assert.deepEqual(validateRecipeSteps([checkpoint])[0], {
    ...checkpoint,
    verifyAfter: { target: { label: "Account home" } },
  });
  for (const invalid of [
    { verificationPhone: "123456" },
    { verificationPhone: "lab-1234" },
    { verificationPhone: "{{dynamic}}" },
    { verifyAfter: undefined },
    { verifyAfter: { target: { label: "Signed out" }, condition: "gone" } },
    { optional: true },
    { reason: "other" },
  ])
    assert.throws(() => validateRecipeSteps([{ ...checkpoint, ...invalid }]), /phone alias/);
});

test("a verification phone in a nested recipe disables continuous capture even in full mode", async (t) => {
  const { job } = await fixture(t);
  assert.equal(runVideoAllowed(job), false);
  assert.deepEqual(automaticEvidencePhases(checkpoint), []);
  assert.equal(automaticFailureEvidenceAllowed(checkpoint), false);
  const handle = await startRunEvidence(job, {} as Device, () => {});
  assert.equal(handle.recordingStarted, false);
  assert.equal(handle.logsStarted, false);
  assert.equal(handle.networkStarted, false);
  assert.equal(handle.manifest.channels.video.status, "redacted");
});

test("early resume fails without persisting the driver's challenge diagnostics", async (t) => {
  const { job } = await fixture(t);
  const lines: string[] = [];
  const runtime = { verifyingPhone: false };
  const pending = runPauseStep(
    {} as Device,
    checkpoint,
    { job, runtime, log: (line) => lines.push(line) },
    async (_device, _step, ctx) => {
      ctx.log("sensitive fixture content");
      throw Error("sensitive fixture content");
    },
  );
  await resumeJob(job.id);
  await assert.rejects(pending, /Could not verify the signed-in screen/);
  assert.equal(runtime.verifyingPhone, true);
  assert.doesNotMatch(JSON.stringify([lines, job.artifacts]), /sensitive fixture content/);
  const proof = job.artifacts.at(-1);
  assert.ok(proof);
  assert.equal(proof.kind, "human-intervention-verified");
  assert.equal((proof.data as { passed: boolean }).passed, false);
});

test("an unattended verification expires without claiming a successful check", async (t) => {
  const { job } = await fixture(t);
  await assert.rejects(
    runPauseStep(
      {} as Device,
      { ...checkpoint, timeoutMs: undefined },
      { job, log: () => {}, defaultHumanCheckpointTimeoutMs: 30 },
      async () => assert.fail("A timeout must not try to verify the screen"),
    ),
    /human checkpoint timed out/,
  );
  assert.equal(job.waitingFor, undefined);
  assert.equal(job.artifacts.at(-1)?.kind, "human-intervention-expired");
});
