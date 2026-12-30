import { type OperationInput } from "@relay/protocol";
import { HttpError, json, parseJsonBody } from "../http.js";
import { recordAudit } from "../security.js";
import {
  applyProofSetup,
  inspectProofSetup,
  previewProofSetup,
} from "../proof/proof-guided-setup.js";
import type { VerificationContext } from "./change-verification-routes.js";

export async function handleProofSetup(context: VerificationContext): Promise<boolean> {
  const { input, runtime, requestId, scope } = context;
  if (input.method === "GET" && input.pathname === "/proofs/setup") {
    const baseRef = new URL(
      input.request.url ?? "/proofs/setup",
      "http://relay.local",
    ).searchParams.get("baseRef");
    try {
      json(
        input.response,
        200,
        await inspectProofSetup({
          projectId: scope.projectId,
          ...(baseRef ? { baseRef } : {}),
        }),
      );
    } catch (error) {
      throw new HttpError(
        409,
        error instanceof Error ? error.message : "Proof setup inspection failed",
        {
          code: "PROOF_SETUP_BLOCKED",
        },
      );
    }
    return true;
  }

  if (input.method === "POST" && input.pathname === "/proofs/setup/preview") {
    const body = (await parseJsonBody(input.request)) as OperationInput<"proof.setup.preview">;
    try {
      json(
        input.response,
        200,
        await previewProofSetup({
          projectId: scope.projectId,
          intent: body,
          ...(runtime.lookupWebDeployment
            ? { lookupWebDeployment: runtime.lookupWebDeployment }
            : {}),
        }),
      );
    } catch (error) {
      throw new HttpError(
        409,
        error instanceof Error ? error.message : "Proof setup preview failed",
        {
          code: "PROOF_SETUP_PREVIEW_BLOCKED",
        },
      );
    }
    return true;
  }

  if (input.method === "POST" && input.pathname === "/proofs/setup/apply") {
    if (!requestId) throw new HttpError(400, "Actor-aware operation context is required");
    const body = (await parseJsonBody(input.request)) as OperationInput<"proof.setup.apply">;
    if (body.confirm !== true) throw new HttpError(400, "confirm must be true");
    try {
      const result = await applyProofSetup({
        projectId: scope.projectId,
        request: body,
        ...(runtime.lookupWebDeployment
          ? { lookupWebDeployment: runtime.lookupWebDeployment }
          : {}),
      });
      recordAudit(input.scope, {
        action: "proof.setup.apply",
        resource: result.registeredBuild.id,
        result: "allow",
      });
      json(input.response, 200, result);
    } catch (error) {
      throw new HttpError(
        409,
        error instanceof Error ? error.message : "Proof setup apply failed",
        {
          code: "PROOF_SETUP_APPLY_BLOCKED",
        },
      );
    }
    return true;
  }
  return false;
}
