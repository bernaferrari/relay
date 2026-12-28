import { HttpError, json, parseJsonOperationInput } from "../http.js";
import { operationRequestContext, parseRouteOperationInput } from "../operations.js";
import { isLoopbackHost, recordAudit } from "../security.js";
import type { ServerRouteInput } from "../server-route-input.js";
import { fleetCommand, fleetEvents, fleetStatus } from "./fleet-service.js";

const noStore = { "Cache-Control": "no-store" };

export async function handleFleetRoute({
  method,
  pathname,
  url,
  scope,
  request,
  response,
}: ServerRouteInput) {
  const operation =
    method === "GET" && pathname === "/e2e/fleet"
      ? "e2e.fleet.status"
      : method === "GET" && pathname === "/e2e/fleet/events"
        ? "e2e.fleet.events"
        : method === "POST" && pathname === "/e2e/fleet/command"
          ? "e2e.fleet.command"
          : undefined;
  if (!operation) return false;
  response.setHeader("Cache-Control", "no-store");
  const actor = operationRequestContext(request)?.command;
  const peer = request.socket.remoteAddress?.replace(/^::ffff:/, "") ?? "";
  if (
    !scope.localTrusted ||
    scope.tokenKind !== "local" ||
    scope.role !== "admin" ||
    !isLoopbackHost(peer) ||
    actor?.actorKind !== "human" ||
    actor.operationId !== operation ||
    scope.organizationId !== (process.env.RELAY_FLEET_ORGANIZATION_ID?.trim() || "local") ||
    scope.projectId !== (process.env.RELAY_FLEET_PROJECT_ID?.trim() || "default")
  ) {
    throw new HttpError(
      403,
      "Fleet access requires a local Relay administrator in the configured project.",
    );
  }
  if (operation === "e2e.fleet.status") {
    parseRouteOperationInput(operation, url);
    json(response, 200, await fleetStatus(), noStore);
  } else if (operation === "e2e.fleet.events") {
    const { jobId } = parseRouteOperationInput(operation, url);
    json(response, 200, await fleetEvents(jobId), noStore);
  } else {
    if (url.search) throw new HttpError(400, "Send the fleet command in a JSON body.");
    const { command } = await parseJsonOperationInput(request, operation, url, {});
    const audit = {
      actorId: actor.actorId,
      action: "e2e.fleet." + (command.action === "review" ? command.decision : command.action),
      resource: "worker" in command ? command.worker : command.jobId,
    };
    try {
      const outcome = await fleetCommand(command);
      recordAudit(scope, { ...audit, result: "allow" });
      json(response, 200, outcome, noStore);
    } catch (error) {
      recordAudit(scope, { ...audit, result: "deny" });
      throw error;
    }
  }
  return true;
}
