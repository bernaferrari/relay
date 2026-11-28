import type { BrowserAccountOverlap } from "@relay/core";
import type { RoutineAccountIsolation, RoutineSharingPolicy } from "@relay/protocol";
import type { RunSavedSignInAdmission } from "../sign-in/sign-in-run-admission.js";

/**
 * Proof tokens for overlap admission. These are not author declarations:
 * `compiled-effect-analysis` means the caller has analyzed the frozen
 * executable effects and proven the safe-shared-read classification, while
 * `server-account-lanes` means the lane identities used for isolated-lane
 * placement are backed by distinct server accounts. The current App Map
 * admission path has neither proof for a plain Test.
 */
export type BrowserTestRunSharingProof = "compiled-effect-analysis";
export type BrowserTestRunAccountIsolationProof = "server-account-lanes";

function effectiveAccountSharing(input: {
  sharing: RoutineSharingPolicy;
  sharingProof?: BrowserTestRunSharingProof;
}): RoutineSharingPolicy {
  if (input.sharing === "safe-shared-read" && input.sharingProof !== "compiled-effect-analysis") {
    // Distinct-account isolation is the strongest semantics an unproven
    // safe/unknown classification can honestly receive. In particular the
    // common default produced by `effectiveSharingPolicy` must never become
    // same-account concurrency merely because no leftover was declared.
    return "isolated-account";
  }
  return input.sharing;
}

function effectiveAccountIsolation(input: {
  sharing: RoutineSharingPolicy;
  accountIsolation?: RoutineAccountIsolation;
  accountIsolationProof?: BrowserTestRunAccountIsolationProof;
}): RoutineAccountIsolation | undefined {
  if (input.sharing !== "isolated-lane") return undefined;
  if (
    input.accountIsolation === "server-account" &&
    input.accountIsolationProof === "server-account-lanes"
  ) {
    return "server-account";
  }
  return "browser-lane-only";
}

/** Browser overlap facts admitted for one frozen Test run. Runtime sign-ins
 * never join the unsigned reader group: they either prove a complete set of
 * local logical account keys or conservatively keep exclusive serialization.
 * Safe-shared-read is proof-carrying for signed-in work; when the App Map
 * classification is merely declared or defaulted, admission downgrades it to
 * isolated-account rather than trusting the absence of a declared mutation. */
export function browserTestRunOverlapAdmission(input: {
  targetKind: "device" | "browser";
  laneId?: string;
  authenticationFixtureId?: string;
  signIns: readonly RunSavedSignInAdmission[];
  sharing: RoutineSharingPolicy;
  accountIsolation?: RoutineAccountIsolation;
  sharingProof?: BrowserTestRunSharingProof;
  accountIsolationProof?: BrowserTestRunAccountIsolationProof;
}): {
  browserIsolation?: "independent";
  browserAccountOverlap?: BrowserAccountOverlap;
} {
  if (
    input.targetKind !== "browser" ||
    input.laneId?.trim() ||
    input.authenticationFixtureId?.trim()
  ) {
    return {};
  }
  if (!input.signIns.length) {
    return input.sharing === "safe-shared-read" ? { browserIsolation: "independent" } : {};
  }
  const separableLocalAccounts = input.signIns.every(
    (signIn) => signIn.source === "local" && Boolean(signIn.reference?.trim()),
  );
  const sharing = effectiveAccountSharing(input);
  if (
    !separableLocalAccounts ||
    (sharing !== "safe-shared-read" &&
      sharing !== "isolated-account" &&
      sharing !== "isolated-lane")
  ) {
    return {};
  }
  const accountIsolation = effectiveAccountIsolation({ ...input, sharing });
  return {
    browserAccountOverlap: {
      accountKeys: input.signIns.map((signIn) => signIn.key),
      sharing,
      ...(accountIsolation ? { accountIsolation } : {}),
    },
  };
}
