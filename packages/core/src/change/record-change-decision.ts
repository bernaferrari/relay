import {
  advanceChangeVerification,
  readChangeVerification,
  type ChangeVerificationScope,
} from "./change-verification-store.js";
import { decideChangeVerification } from "./change-proof-decision.js";
import type { ChangeVerification } from "@relay/protocol";
/** Server-owned terminal transition. Callers supply immutable Run facts; this
 * function recomputes the decision before appending Run/evidence identities. */
export async function recordChangeVerificationDecision(
  input: ChangeVerificationScope & {
    proofId: string;
    expectedVersion: number;
    caseResults: readonly unknown[];
    actorId: string;
    requestId: string;
    requestDigest: ChangeVerification["lastMutation"]["requestDigest"];
    at: number;
  },
): Promise<ChangeVerification> {
  const proof = await readChangeVerification(input, input.proofId);
  if (!proof) throw new Error("Change Verification not found in this project");
  const decision = decideChangeVerification({ proof, caseResults: input.caseResults });
  return advanceChangeVerification({
    organizationId: input.organizationId,
    projectId: input.projectId,
    proofId: input.proofId,
    expectedVersion: input.expectedVersion,
    state: decision.state,
    actorId: input.actorId,
    requestId: input.requestId,
    requestDigest: input.requestDigest,
    action: "record-decision",
    at: input.at,
    runIds: [...new Set([...proof.runIds, ...decision.runIds])],
    evidenceDigests: [...new Set([...proof.evidenceDigests, ...decision.evidenceDigests])],
    firstCausalFailure: decision.firstCausalFailure,
    coverageGaps: decision.coverageGaps,
    residualRisk: decision.residualRisk,
    smallestNextVerification: decision.smallestNextVerification,
  });
}
