import assert from "node:assert/strict";
import test from "node:test";
import { browserTestRunOverlapAdmission } from "./app-map-test-run-overlap.js";

const local = (key: string) => ({
  key,
  source: "local" as const,
  reference: `signin:00000000-0000-4000-8000-000000000000:1`,
});

test("unproven safe-shared-read downgrades to isolated-account for signed-in work", () => {
  assert.deepEqual(
    browserTestRunOverlapAdmission({
      targetKind: "browser",
      signIns: [local("admin"), local("member")],
      sharing: "safe-shared-read",
    }),
    {
      browserAccountOverlap: {
        accountKeys: ["admin", "member"],
        sharing: "isolated-account",
      },
    },
    "a declared or defaulted safe classification is not same-account proof",
  );
});

test("compiled-effect proof preserves safe-shared-read account admission", () => {
  assert.deepEqual(
    browserTestRunOverlapAdmission({
      targetKind: "browser",
      signIns: [local("member")],
      sharing: "safe-shared-read",
      sharingProof: "compiled-effect-analysis",
    }),
    {
      browserAccountOverlap: {
        accountKeys: ["member"],
        sharing: "safe-shared-read",
      },
    },
  );
});

test("restrictive account sharing passes through and fail-closed stays exclusive", () => {
  assert.deepEqual(
    browserTestRunOverlapAdmission({
      targetKind: "browser",
      signIns: [local("member")],
      sharing: "isolated-account",
    }).browserAccountOverlap,
    {
      accountKeys: ["member"],
      sharing: "isolated-account",
    },
  );
  assert.equal(
    browserTestRunOverlapAdmission({
      targetKind: "browser",
      signIns: [local("member")],
      sharing: "fail-closed",
    }).browserAccountOverlap,
    undefined,
  );
});

test("isolated-lane uses browser-lane isolation unless server-account lanes are proven", () => {
  assert.deepEqual(
    browserTestRunOverlapAdmission({
      targetKind: "browser",
      signIns: [local("member")],
      sharing: "isolated-lane",
      accountIsolation: "server-account",
    }).browserAccountOverlap,
    {
      accountKeys: ["member"],
      sharing: "isolated-lane",
      accountIsolation: "browser-lane-only",
    },
    "a declared server-account isolation is not proof that proof-run lanes are server-backed",
  );
  assert.deepEqual(
    browserTestRunOverlapAdmission({
      targetKind: "browser",
      signIns: [local("member")],
      sharing: "isolated-lane",
      accountIsolation: "server-account",
      accountIsolationProof: "server-account-lanes",
    }).browserAccountOverlap,
    {
      accountKeys: ["member"],
      sharing: "isolated-lane",
      accountIsolation: "server-account",
    },
  );
});

test("ambient environment credentials never prove account separability", () => {
  assert.deepEqual(
    browserTestRunOverlapAdmission({
      targetKind: "browser",
      signIns: [{ key: "member", source: "environment" }],
      sharing: "safe-shared-read",
      sharingProof: "compiled-effect-analysis",
    }),
    {},
  );
});

test("signed-in tests never join unsigned isolation; unsigned safe tests keep it", () => {
  assert.deepEqual(
    browserTestRunOverlapAdmission({
      targetKind: "browser",
      signIns: [],
      sharing: "safe-shared-read",
    }),
    { browserIsolation: "independent" },
  );
  assert.equal(
    browserTestRunOverlapAdmission({
      targetKind: "browser",
      signIns: [local("member")],
      sharing: "safe-shared-read",
      sharingProof: "compiled-effect-analysis",
    }).browserIsolation,
    undefined,
  );
});

test("lane, fixture, batch-external device, and non-browser work keep existing serialization", () => {
  for (const override of [
    { laneId: "nightly" },
    { authenticationFixtureId: "authfx:member:1" },
    { targetKind: "device" as const },
  ]) {
    assert.deepEqual(
      browserTestRunOverlapAdmission({
        targetKind: "browser",
        signIns: [local("member")],
        sharing: "safe-shared-read",
        sharingProof: "compiled-effect-analysis",
        ...override,
      }),
      {},
    );
  }
});
