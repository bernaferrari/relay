import { HttpError, json, parseJsonOperationInput } from "./http.js";
import { deliverIssue, issueProviders } from "./issue-delivery.js";
import { linkedIssues } from "./issue-receipts.js";
import { refreshIssueStatus } from "./issue-status.js";
import { operationRequestContext, parseRouteOperationInput } from "./operations.js";
import { recordAudit } from "./security.js";
import type { ServerRouteInput } from "./server-route-input.js";

export async function handleIssueDeliveryRoute({
  request,
  response,
  scope,
  method,
  pathname,
  url,
}: ServerRouteInput) {
  if (method === "GET" && pathname === "/issues/destinations") {
    const providers = scope.role === "admin" ? await issueProviders(scope) : [];
    json(response, 200, { destinations: providers.map(({ target }) => target) });
    return true;
  }
  if (method === "GET" && pathname === "/issues/links") {
    if (scope.role !== "admin")
      throw new HttpError(403, "Only workspace administrators can view linked issues.");
    const source = parseRouteOperationInput("issue.links", url);
    json(
      response,
      200,
      { issues: linkedIssues(scope, await issueProviders(scope), source) },
      { "Cache-Control": "no-store" },
    );
    return true;
  }
  if (method !== "POST" || (pathname !== "/issues/deliver" && pathname !== "/issues/status"))
    return false;
  const actor = operationRequestContext(request)?.command;
  if (
    scope.role !== "admin" ||
    actor?.actorKind !== "human" ||
    actor.operationId !== (pathname === "/issues/status" ? "issue.status" : "issue.deliver")
  ) {
    throw new HttpError(403, "A workspace administrator must confirm this action in Relay.");
  }
  if (pathname === "/issues/status") {
    const input = await parseJsonOperationInput(request, "issue.status", url, {});
    recordAudit(scope, {
      action: "issue.status",
      actorId: actor.actorId,
      resource: input.source.kind,
      target: input.target.provider,
      result: "allow",
    });
    json(response, 200, await refreshIssueStatus(scope, await issueProviders(scope), input));
    return true;
  }
  const draft = await parseJsonOperationInput(request, "issue.deliver", url, {});
  recordAudit(scope, {
    action: "issue.deliver",
    actorId: actor.actorId,
    resource: draft.source.kind,
    target: draft.target.provider,
    result: "allow",
  });
  json(response, 200, await deliverIssue(scope, await issueProviders(scope), draft));
  return true;
}
