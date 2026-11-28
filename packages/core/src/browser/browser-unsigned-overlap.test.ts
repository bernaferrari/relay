import assert from "node:assert/strict";
import test from "node:test";
import { ensureControl, requestCancel, clearControl } from "../execution/control.js";
import type { RoutineAccountIsolation } from "@relay/protocol";
import {
  acquireUnsignedBrowserOverlap,
  resetUnsignedBrowserOverlapForTests,
  unsignedBrowserOverlapAdmissionForJob,
  unsignedBrowserOverlapSnapshot,
  type BrowserAccountOverlapSharing,
} from "./browser-unsigned-overlap.js";

test("shared holders overlap while an exclusive holder waits for them to drain", async () => {
  resetUnsignedBrowserOverlapForTests();
  const first = await acquireUnsignedBrowserOverlap({ targetId: "web-a", mode: "shared" });
  const second = await acquireUnsignedBrowserOverlap({ targetId: "web-a", mode: "shared" });
  assert.deepEqual(unsignedBrowserOverlapSnapshot("web-a"), {
    readers: 2,
    writerActive: false,
    queued: 0,
    queuedExclusive: 0,
  });

  let writerGranted = false;
  const writer = acquireUnsignedBrowserOverlap({ targetId: "web-a", mode: "exclusive" }).then(
    (release) => {
      writerGranted = true;
      return release;
    },
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(writerGranted, false);
  assert.equal(unsignedBrowserOverlapSnapshot("web-a").queuedExclusive, 1);

  first();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(writerGranted, false, "one remaining reader still holds the writer");
  second();
  const releaseWriter = await writer;
  assert.equal(writerGranted, true);
  assert.equal(unsignedBrowserOverlapSnapshot("web-a").writerActive, true);
  releaseWriter();
  assert.deepEqual(unsignedBrowserOverlapSnapshot("web-a"), {
    readers: 0,
    writerActive: false,
    queued: 0,
    queuedExclusive: 0,
  });
});

test("an exclusive holder blocks later shared readers in FIFO order", async () => {
  resetUnsignedBrowserOverlapForTests();
  const releaseWriter = await acquireUnsignedBrowserOverlap({
    targetId: "web-b",
    mode: "exclusive",
  });
  let readerGranted = false;
  const reader = acquireUnsignedBrowserOverlap({ targetId: "web-b", mode: "shared" }).then(
    (release) => {
      readerGranted = true;
      return release;
    },
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(readerGranted, false);
  releaseWriter();
  const releaseReader = await reader;
  assert.equal(readerGranted, true);
  releaseReader();
});

test("a queued exclusive writer turns later readers back even when earlier readers hold", async () => {
  resetUnsignedBrowserOverlapForTests();
  const firstReader = await acquireUnsignedBrowserOverlap({ targetId: "web-c", mode: "shared" });
  const writer = acquireUnsignedBrowserOverlap({ targetId: "web-c", mode: "exclusive" });
  void writer.catch(() => undefined);
  let lateReaderGranted = false;
  const lateReader = acquireUnsignedBrowserOverlap({ targetId: "web-c", mode: "shared" }).then(
    (release) => {
      lateReaderGranted = true;
      return release;
    },
  );
  await new Promise((resolve) => setImmediate(resolve));
  // FIFO fairness: the late reader queues behind the writer instead of
  // starving it behind an endless stream of independent runs.
  assert.equal(lateReaderGranted, false);
  firstReader();
  const releaseWriter = await writer;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(lateReaderGranted, false);
  releaseWriter();
  const releaseLateReader = await lateReader;
  releaseLateReader();
});

test("cancelling a queued waiter removes it without consuming a grant", async () => {
  resetUnsignedBrowserOverlapForTests();
  const jobId = "job-cancelled-waiter";
  ensureControl(jobId);
  const blocker = await acquireUnsignedBrowserOverlap({ targetId: "web-d", mode: "exclusive" });
  const waiting = acquireUnsignedBrowserOverlap({ targetId: "web-d", mode: "shared", jobId });
  const assertion = assert.rejects(waiting, /cancelled/iu);
  await new Promise((resolve) => setImmediate(resolve));
  requestCancel(jobId);
  await assertion;
  assert.deepEqual(unsignedBrowserOverlapSnapshot("web-d"), {
    readers: 0,
    writerActive: true,
    queued: 0,
    queuedExclusive: 0,
  });
  blocker();
  clearControl(jobId);
});

test("a grant that races cancellation is released instead of leaking a reader", async () => {
  resetUnsignedBrowserOverlapForTests();
  const jobId = "job-racing-grant";
  ensureControl(jobId);
  // Already cancelled before acquiring: the grant is immediately available,
  // so the acquire race must still release it when the cancellation wins.
  requestCancel(jobId);
  await assert.rejects(
    acquireUnsignedBrowserOverlap({ targetId: "web-e", mode: "shared", jobId }),
    /cancelled/iu,
  );
  assert.deepEqual(unsignedBrowserOverlapSnapshot("web-e"), {
    readers: 0,
    writerActive: false,
    queued: 0,
    queuedExclusive: 0,
  });
  clearControl(jobId);
});

test("independent classified jobs are readers; unclassified bare jobs are writers", () => {
  assert.deepEqual(
    unsignedBrowserOverlapAdmissionForJob({
      targetKind: "browser",
      browserTargetId: "web-f",
      browserIsolation: "independent",
    }),
    { targetId: "web-f", mode: "shared" },
  );
  assert.deepEqual(
    unsignedBrowserOverlapAdmissionForJob({
      targetKind: "browser",
      browserTargetId: "web-f",
    }),
    { targetId: "web-f", mode: "exclusive" },
  );
  assert.equal(
    unsignedBrowserOverlapAdmissionForJob({
      targetKind: "browser",
      browserTargetId: "web-f",
      browserCaseProfile: { authenticationFixtureId: "authfx:a:1" },
    }),
    undefined,
    "fixture accounts keep their own account lane outside the unsigned gate",
  );
  assert.equal(
    unsignedBrowserOverlapAdmissionForJob({
      targetKind: "browser",
      browserTargetId: "web-f",
      laneId: "nightly-a",
    }),
    undefined,
    "invoked lanes keep their explicit serialization outside the unsigned gate",
  );
  assert.equal(
    unsignedBrowserOverlapAdmissionForJob({
      targetKind: "device",
      browserTargetId: undefined,
    }),
    undefined,
  );
});

test("overlap admission is scoped per target", async () => {
  resetUnsignedBrowserOverlapForTests();
  const writer = await acquireUnsignedBrowserOverlap({ targetId: "web-g", mode: "exclusive" });
  const otherTargetReader = await acquireUnsignedBrowserOverlap({
    targetId: "web-h",
    mode: "shared",
  });
  writer();
  otherTargetReader();
});

function signInGraph(...accountKeys: string[]) {
  return {
    root: {
      id: "root",
      title: "root",
      source: "custom" as const,
      createdAt: 1,
      updatedAt: 1,
      steps: accountKeys.map((accountKey) => ({
        kind: "act" as const,
        intent: `Sign in with the saved account "${accountKey}"`,
        auth: { type: "sign-in" as const, accountKey },
      })),
    },
  };
}

function accountJob(input: {
  targetId?: string;
  accountKeys?: string[];
  sharing?: "safe-shared-read" | "isolated-account" | "isolated-lane";
  accountIsolation?: RoutineAccountIsolation;
  unsignedLaneId?: string;
  projectId?: string;
  batchId?: string;
}) {
  const accountKeys = input.accountKeys ?? ["member"];
  return {
    targetKind: "browser",
    browserTargetId: input.targetId ?? "web-accounts",
    ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
    browserAccountOverlap: {
      accountKeys,
      sharing: input.sharing ?? "safe-shared-read",
      ...(input.accountIsolation ? { accountIsolation: input.accountIsolation } : {}),
    },
    recipeGraph: signInGraph(...accountKeys),
    ...(input.unsignedLaneId ? { unsignedLaneId: input.unsignedLaneId } : {}),
    ...(input.batchId ? { batchId: input.batchId } : {}),
  } as const;
}

type MatrixPlacement = {
  accountKeys: readonly string[];
  sharing: BrowserAccountOverlapSharing;
  accountIsolation?: RoutineAccountIsolation;
  laneId?: string;
};

async function accountPairOverlaps(
  left: MatrixPlacement,
  right: MatrixPlacement,
): Promise<boolean> {
  resetUnsignedBrowserOverlapForTests();
  const targetId = "web-sharing-matrix";
  const acquire = (placement: MatrixPlacement) =>
    acquireUnsignedBrowserOverlap({
      targetId,
      mode: "account",
      accountKeys: placement.accountKeys,
      accountSharing: placement.sharing,
      ...(placement.accountIsolation ? { accountIsolation: placement.accountIsolation } : {}),
      ...(placement.laneId ? { laneId: placement.laneId } : {}),
    });
  const releaseLeft = await acquire(left);
  let rightGranted = false;
  const pendingRight = acquire(right).then((release) => {
    rightGranted = true;
    return release;
  });
  await new Promise((resolve) => setImmediate(resolve));
  if (rightGranted) {
    (await pendingRight)();
    releaseLeft();
    return true;
  }
  releaseLeft();
  (await pendingRight)();
  return false;
}

test("proven safe-shared-read account holders overlap even on the same account", async () => {
  resetUnsignedBrowserOverlapForTests();
  const first = await acquireUnsignedBrowserOverlap({
    targetId: "web-account-gate",
    mode: "account",
    accountKeys: ['["project","admin"]'],
    accountSharing: "safe-shared-read",
    laneId: "unsigned-run:first",
  });
  const same = await acquireUnsignedBrowserOverlap({
    targetId: "web-account-gate",
    mode: "account",
    accountKeys: ['["project","admin"]'],
    accountSharing: "safe-shared-read",
    laneId: "unsigned-run:second",
  });
  assert.equal(unsignedBrowserOverlapSnapshot("web-account-gate").readers, 2);
  first();
  same();
});

test("same-account isolated-account holders still serialize", async () => {
  resetUnsignedBrowserOverlapForTests();
  const first = await acquireUnsignedBrowserOverlap({
    targetId: "web-account-isolated",
    mode: "account",
    accountKeys: ['["project","admin"]'],
    accountSharing: "isolated-account",
    laneId: "unsigned-run:first",
  });
  let sameGranted = false;
  const same = acquireUnsignedBrowserOverlap({
    targetId: "web-account-isolated",
    mode: "account",
    accountKeys: ['["project","admin"]'],
    accountSharing: "isolated-account",
    laneId: "unsigned-run:second",
  }).then((release) => {
    sameGranted = true;
    return release;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(sameGranted, false);
  first();
  const releaseSame = await same;
  assert.equal(sameGranted, true);
  releaseSame();
});

test("the mutatingWorkMayShare matrix is enforced pairwise through the gate", async () => {
  const admin = ['["project","admin"]'] as const;
  const member = ['["project","member"]'] as const;
  const placement = (
    accountKeys: readonly string[],
    sharing: BrowserAccountOverlapSharing,
    laneId: string | undefined,
    accountIsolation?: RoutineAccountIsolation,
  ): MatrixPlacement => ({
    accountKeys,
    sharing,
    ...(laneId ? { laneId } : {}),
    ...(accountIsolation ? { accountIsolation } : {}),
  });
  const cases: Array<{
    name: string;
    left: MatrixPlacement;
    right: MatrixPlacement;
    expected: boolean;
  }> = [
    {
      name: "safe-shared-read allows the same account on the same lane",
      left: placement(admin, "safe-shared-read", "lane-a"),
      right: placement(admin, "safe-shared-read", "lane-a"),
      expected: true,
    },
    {
      name: "safe-shared-read allows the same account without lane facts",
      left: placement(admin, "safe-shared-read", undefined),
      right: placement(admin, "safe-shared-read", undefined),
      expected: true,
    },
    {
      name: "isolated-account allows distinct accounts even on one lane",
      left: placement(admin, "isolated-account", "lane-a"),
      right: placement(member, "isolated-account", "lane-a"),
      expected: true,
    },
    {
      name: "isolated-account rejects the same account across lanes",
      left: placement(admin, "isolated-account", "lane-a"),
      right: placement(admin, "isolated-account", "lane-b"),
      expected: false,
    },
    {
      name: "browser-lane isolated-lane allows distinct accounts on distinct lanes",
      left: placement(admin, "isolated-lane", "lane-a", "browser-lane-only"),
      right: placement(member, "isolated-lane", "lane-b", "browser-lane-only"),
      expected: true,
    },
    {
      name: "browser-lane isolated-lane rejects distinct accounts on one lane",
      left: placement(admin, "isolated-lane", "lane-a", "browser-lane-only"),
      right: placement(member, "isolated-lane", "lane-a", "browser-lane-only"),
      expected: false,
    },
    {
      name: "browser-lane isolated-lane rejects the same account across lanes",
      left: placement(admin, "isolated-lane", "lane-a", "browser-lane-only"),
      right: placement(admin, "isolated-lane", "lane-b", "browser-lane-only"),
      expected: false,
    },
    {
      name: "browser-lane isolated-lane rejects distinct accounts when lane facts are missing",
      left: placement(admin, "isolated-lane", undefined, "browser-lane-only"),
      right: placement(member, "isolated-lane", "lane-b", "browser-lane-only"),
      expected: false,
    },
    {
      name: "server-account isolated-lane allows distinct accounts on one lane",
      left: placement(admin, "isolated-lane", "lane-a", "server-account"),
      right: placement(member, "isolated-lane", "lane-a", "server-account"),
      expected: true,
    },
    {
      name: "server-account isolated-lane allows one account across distinct lanes",
      left: placement(admin, "isolated-lane", "lane-a", "server-account"),
      right: placement(admin, "isolated-lane", "lane-b", "server-account"),
      expected: true,
    },
    {
      name: "server-account isolated-lane rejects one account on one lane",
      left: placement(admin, "isolated-lane", "lane-a", "server-account"),
      right: placement(admin, "isolated-lane", "lane-a", "server-account"),
      expected: false,
    },
    {
      name: "isolated-lane rejects same-account overlap when lane facts are missing",
      left: placement(admin, "isolated-lane", undefined, "server-account"),
      right: placement(admin, "isolated-lane", undefined, "server-account"),
      expected: false,
    },
  ];
  for (const testCase of cases) {
    assert.equal(
      await accountPairOverlaps(testCase.left, testCase.right),
      testCase.expected,
      testCase.name,
    );
  }
});

test("multi-account runs serialize when their account sets intersect", async () => {
  resetUnsignedBrowserOverlapForTests();
  const first = await acquireUnsignedBrowserOverlap({
    targetId: "web-multi-account",
    mode: "account",
    accountKeys: ['["project","admin"]', '["project","member"]'],
    accountSharing: "isolated-account",
  });
  let overlappingGranted = false;
  const overlapping = acquireUnsignedBrowserOverlap({
    targetId: "web-multi-account",
    mode: "account",
    accountKeys: ['["project","member"]', '["project","viewer"]'],
    accountSharing: "isolated-account",
  }).then((release) => {
    overlappingGranted = true;
    return release;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(overlappingGranted, false);
  first();
  (await overlapping)();
});

test("multi-account isolated holders overlap when every account is distinct", async () => {
  resetUnsignedBrowserOverlapForTests();
  const first = await acquireUnsignedBrowserOverlap({
    targetId: "web-multi-account-disjoint",
    mode: "account",
    accountKeys: ['["project","admin"]', '["project","member"]'],
    accountSharing: "isolated-account",
  });
  const second = await acquireUnsignedBrowserOverlap({
    targetId: "web-multi-account-disjoint",
    mode: "account",
    accountKeys: ['["project","owner"]', '["project","viewer"]'],
    accountSharing: "isolated-account",
  });
  assert.equal(unsignedBrowserOverlapSnapshot("web-multi-account-disjoint").readers, 2);
  first();
  second();
});

test("safe account lanes overlap unsigned readers but isolated account lanes do not", async () => {
  resetUnsignedBrowserOverlapForTests();
  const unsigned = await acquireUnsignedBrowserOverlap({
    targetId: "web-unsigned-interaction",
    mode: "shared",
  });
  const safeAccount = await acquireUnsignedBrowserOverlap({
    targetId: "web-unsigned-interaction",
    mode: "account",
    accountKeys: ['["project","member"]'],
    accountSharing: "safe-shared-read",
  });
  assert.equal(unsignedBrowserOverlapSnapshot("web-unsigned-interaction").readers, 2);

  let isolatedGranted = false;
  const isolated = acquireUnsignedBrowserOverlap({
    targetId: "web-unsigned-interaction",
    mode: "account",
    accountKeys: ['["project","admin"]'],
    accountSharing: "isolated-account",
  }).then((release) => {
    isolatedGranted = true;
    return release;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(isolatedGranted, false, "unsigned is not proof of a distinct account");
  unsigned();
  safeAccount();
  (await isolated)();
});

test("a restrictive account policy is not weakened by a safe peer", async () => {
  resetUnsignedBrowserOverlapForTests();
  const safe = await acquireUnsignedBrowserOverlap({
    targetId: "web-mixed-policy",
    mode: "account",
    accountKeys: ['["project","member"]'],
    accountSharing: "safe-shared-read",
    laneId: "unsigned-run:safe",
  });
  let restrictiveGranted = false;
  const restrictive = acquireUnsignedBrowserOverlap({
    targetId: "web-mixed-policy",
    mode: "account",
    accountKeys: ['["project","member"]'],
    accountSharing: "isolated-account",
    laneId: "unsigned-run:restrictive",
  }).then((release) => {
    restrictiveGranted = true;
    return release;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(
    restrictiveGranted,
    false,
    "safe-shared-read is directional proof only; the isolated peer still fails closed",
  );
  safe();
  (await restrictive)();
});

test("isolated-lane accounts overlap unsigned readers only when distinct lanes are proven", async () => {
  resetUnsignedBrowserOverlapForTests();
  const unsigned = await acquireUnsignedBrowserOverlap({
    targetId: "web-lane-unsigned",
    mode: "shared",
    laneId: "unsigned-run:unsigned",
  });
  const distinctLane = await acquireUnsignedBrowserOverlap({
    targetId: "web-lane-unsigned",
    mode: "account",
    accountKeys: ['["project","member"]'],
    accountSharing: "isolated-lane",
    accountIsolation: "browser-lane-only",
    laneId: "unsigned-run:member",
  });
  unsigned();
  distinctLane();

  const unsignedWithoutLane = await acquireUnsignedBrowserOverlap({
    targetId: "web-lane-unsigned",
    mode: "shared",
  });
  let accountGranted = false;
  const accountWithoutLaneProof = acquireUnsignedBrowserOverlap({
    targetId: "web-lane-unsigned",
    mode: "account",
    accountKeys: ['["project","member"]'],
    accountSharing: "isolated-lane",
    accountIsolation: "browser-lane-only",
  }).then((release) => {
    accountGranted = true;
    return release;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(accountGranted, false, "missing lane identity cannot prove isolated-lane placement");
  unsignedWithoutLane();
  (await accountWithoutLaneProof)();
});

test("account lanes preserve FIFO fairness with exclusive work and unsigned readers", async () => {
  resetUnsignedBrowserOverlapForTests();
  const account = await acquireUnsignedBrowserOverlap({
    targetId: "web-fair-accounts",
    mode: "account",
    accountKeys: ['["project","member"]'],
    accountSharing: "safe-shared-read",
  });
  const writer = acquireUnsignedBrowserOverlap({
    targetId: "web-fair-accounts",
    mode: "exclusive",
  });
  void writer.catch(() => undefined);
  let readerGranted = false;
  const reader = acquireUnsignedBrowserOverlap({
    targetId: "web-fair-accounts",
    mode: "shared",
  }).then((release) => {
    readerGranted = true;
    return release;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(readerGranted, false, "reader must not bypass the earlier writer");
  account();
  const releaseWriter = await writer;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(readerGranted, false);
  releaseWriter();
  (await reader)();
});

test("validated sign-in jobs derive account admission; unknown identity stays exclusive", () => {
  const admission = unsignedBrowserOverlapAdmissionForJob(
    accountJob({
      projectId: "project",
      sharing: "isolated-lane",
      accountIsolation: "server-account",
      unsignedLaneId: "unsigned-run:admission",
    }),
  );
  assert.equal(admission?.mode, "account");
  assert.deepEqual(admission?.accountKeys, ['["project","member"]']);
  assert.equal(admission?.accountSharing, "isolated-lane");
  assert.equal(admission?.accountIsolation, "server-account");
  assert.equal(admission?.laneId, "unsigned-run:admission");

  assert.equal(
    unsignedBrowserOverlapAdmissionForJob(
      accountJob({
        projectId: "project",
        accountIsolation: "invented-isolation" as RoutineAccountIsolation,
      }),
    )?.mode,
    "exclusive",
    "unknown isolation cannot use an account lane",
  );
  assert.equal(
    unsignedBrowserOverlapAdmissionForJob(accountJob({}))?.mode,
    "exclusive",
    "a missing project scope cannot prove the account identity",
  );
  assert.equal(
    unsignedBrowserOverlapAdmissionForJob({
      ...accountJob({ projectId: "project" }),
      browserAccountOverlap: { accountKeys: ["other"], sharing: "safe-shared-read" },
    })?.mode,
    "exclusive",
    "admission must match the frozen graph exactly",
  );
  assert.equal(
    unsignedBrowserOverlapAdmissionForJob(accountJob({ projectId: "project", batchId: "batch" }))
      ?.mode,
    "exclusive",
  );
  assert.equal(
    unsignedBrowserOverlapAdmissionForJob({
      targetKind: "browser",
      browserTargetId: "web-f",
      browserIsolation: "independent",
      recipeGraph: signInGraph("member"),
    })?.mode,
    "exclusive",
    "a signed-in graph can never pose as an unsigned independent reader",
  );
});
