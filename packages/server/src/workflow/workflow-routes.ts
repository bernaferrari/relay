import { parseAppMapRuntimeTargetProfile } from "@relay/core/app-map-runtime-target-profile";
import type http from "node:http";
import {
  cancelJob,
  currentOperationContext,
  authoringSessions,
  getJob,
  listJobs,
  findRepeatCampaignsByWorkflow,
  now,
  readDurableWorkflow,
  readCombineCampaign,
  projectCombineCampaign,
  transitionDurableWorkflow,
  type DurableWorkflowRead,
  type AuthoringRuntime,
  type TestJob,
} from "@relay/core";
import type {
  AuthoringSession,
  CreateAuthoringSessionInput,
  DurableWorkflowRecord,
  WorkflowJsonValue,
} from "@relay/protocol";
import { HttpError, json, matchPath, parseJsonOperationInput } from "../http.js";
import { recordAudit, type RequestContext } from "../security.js";
import { assertJobAccess, assertTargetControl, assertTargetLease } from "../access-control.js";
import {
  assertAuthoringTransitionAccess,
  beginControlledAuthoringSession,
  executeControlledAuthoringTransition,
} from "../authoring/authoring-routes.js";
import {
  reconcileAuthoring,
  type AuthoringWorkflowTransitionInput,
} from "./workflow-authoring-reconciliation.js";
import {
  assertRepeatWorkflowAccess,
  reconcileRepeat,
  type RepeatReconciliationRuntime,
} from "./workflow-repeat-reconciliation.js";
import {
  transitionRepeatWorkflow,
  type RepeatWorkflowTransitionInput,
} from "./workflow-repeat-transition.js";
import { handleWorkflowCreateRoute } from "./workflow-create-route.js";
import { jsonRecord, workflowNotFound } from "./workflow-identity.js";
import type { OperationInput } from "@relay/protocol";
import { transitionAuthoring } from "./workflow-authoring-transition.js";

const terminalJobStatuses = new Set([
  "ok",
  "healed",
  "succeeded",
  "completed",
  "error",
  "failed",
  "cancelled",
  "canceled",
]);

export type WorkflowRouteRuntime = RepeatReconciliationRuntime & {
  now: typeof now;
  getJob: typeof getJob;
  listJobs: typeof listJobs;
  cancelJob: typeof cancelJob;
  assertTargetControl: typeof assertTargetControl;
  transitionWorkflow: typeof transitionDurableWorkflow;
  authoringRuntime?: AuthoringRuntime;
  getAuthoringSession(id: string): Promise<AuthoringSession>;
  listAuthoringSessions(projectId: string): Promise<AuthoringSession[]>;
  beginAuthoringSession(
    scope: RequestContext,
    input: CreateAuthoringSessionInput,
    runtime?: AuthoringRuntime,
  ): Promise<AuthoringSession>;
  assertAuthoringStartAccess(
    scope: RequestContext,
    targetId: string,
    leaseId: string,
  ): Promise<void>;
  assertAuthoringAccess(
    scope: RequestContext,
    session: AuthoringSession,
    action: AuthoringWorkflowTransitionInput["action"],
  ): Promise<void>;
  transitionAuthoringSession(
    scope: RequestContext,
    sessionId: string,
    input: AuthoringWorkflowTransitionInput,
    runtime?: AuthoringRuntime,
    workflowMutation?: NonNullable<AuthoringSession["workflowMutation"]>,
  ): Promise<AuthoringSession>;
};

const defaultRuntime: WorkflowRouteRuntime = {
  now,
  getJob,
  listJobs,
  cancelJob,
  assertTargetControl,
  transitionWorkflow: transitionDurableWorkflow,
  getAuthoringSession: (id) => authoringSessions.get(id),
  listAuthoringSessions: (projectId) => authoringSessions.list(projectId, { includeHistory: true }),
  beginAuthoringSession: beginControlledAuthoringSession,
  assertAuthoringStartAccess: assertTargetLease,
  assertAuthoringAccess: assertAuthoringTransitionAccess,
  transitionAuthoringSession: executeControlledAuthoringTransition,
  readRepeatCampaign: readCombineCampaign,
  findRepeatCampaignsByWorkflow,
  projectRepeatCampaign: projectCombineCampaign,
};

function artifact(job: TestJob, kind: string): Record<string, unknown> | undefined {
  return job.artifacts.find((candidate) => candidate.kind === kind)?.data as
    | Record<string, unknown>
    | undefined;
}

function runIdentityFromJob(
  record: DurableWorkflowRecord,
  job: TestJob,
): WorkflowJsonValue | undefined {
  if (record.kind !== "run-test" || job.projectId !== record.projectId) return undefined;
  const frozen = jsonRecord(record.frozenIdentity);
  if (!frozen) return undefined;
  const requestId = frozen.workflowRequestId;
  if (typeof requestId === "string") {
    const request = artifact(job, "app-map-test-workflow-request");
    if (request?.requestId !== requestId) return undefined;
  } else if (!record.adoptedLegacyRefDigest) return undefined;
  const execution = artifact(job, "app-map-test-execution-intent");
  const sourcePlan =
    execution?.sourcePlan && typeof execution.sourcePlan === "object"
      ? (execution.sourcePlan as Record<string, unknown>)
      : undefined;
  if (
    !sourcePlan ||
    sourcePlan.appMapId !== frozen.appMapId ||
    sourcePlan.appMapRevision !== frozen.appMapRevision ||
    sourcePlan.testId !== frozen.testId ||
    typeof sourcePlan.rootRecipeId !== "string" ||
    !sourcePlan.rootRecipeId ||
    typeof sourcePlan.digest !== "string" ||
    !sourcePlan.digest
  ) {
    return undefined;
  }
  if (frozen.target === undefined) return undefined;
  const target = jsonRecord(frozen.target);
  if (!target) return undefined;
  const targetMatches =
    target.kind === "device"
      ? job.serial === target.targetId && job.platform === target.platform
      : target.kind === "browser"
        ? job.browserTargetId === target.targetId
        : false;
  if (!targetMatches) return undefined;
  const selected = execution?.selectedRuntimeTargetProfile;
  const profile = selected === undefined ? undefined : parseAppMapRuntimeTargetProfile(selected);
  const plan = execution?.plan;
  const planProfiles =
    plan && typeof plan === "object" && !Array.isArray(plan)
      ? (plan as Record<string, unknown>).rawAccessibilityTargetProfiles
      : undefined;
  const nativeProfileRequired =
    target.kind === "device" &&
    Array.isArray(planProfiles) &&
    planProfiles.some(
      (candidate: unknown) =>
        candidate &&
        typeof candidate === "object" &&
        (candidate as Record<string, unknown>).targetId === target.targetId &&
        (candidate as Record<string, unknown>).platform === target.platform,
    );
  if (
    (selected !== undefined && !profile) ||
    (nativeProfileRequired && !profile) ||
    (profile && (profile.targetId !== target.targetId || profile.platform !== target.platform)) ||
    (frozen.targetProfileId !== undefined && profile?.id !== frozen.targetProfileId)
  )
    return undefined;
  return {
    ...frozen,
    rootRecipeId: sourcePlan.rootRecipeId,
    planDigest: sourcePlan.digest,
    ...(profile ? { targetProfileId: profile.id } : {}),
  };
}

function scopedJob(
  scope: RequestContext,
  runtime: WorkflowRouteRuntime,
  workflow: DurableWorkflowRead,
): TestJob | undefined {
  const resource = workflow.record.resource;
  if (resource?.kind !== "job") return undefined;
  const job = runtime.getJob(resource.id);
  if (!job || job.projectId !== scope.projectId) return undefined;
  return runIdentityFromJob(workflow.record, job) ? job : undefined;
}

function jobIsAccessible(scope: RequestContext, job: TestJob): boolean {
  return scope.localTrusted || (job.projectId === scope.projectId && job.ownerId === scope.subject);
}

async function expireIfNeeded(
  scope: RequestContext,
  workflow: DurableWorkflowRead,
  actorId: string,
  at: number,
): Promise<DurableWorkflowRead> {
  if (workflow.record.status === "expired" || workflow.record.expiresAt > at) return workflow;
  const expired = await transitionDurableWorkflow({
    organizationId: scope.organizationId,
    projectId: scope.projectId,
    workflowId: workflow.record.workflowId,
    expectedVersion: workflow.record.version,
    actorId,
    transition: "expired",
    status: "active",
    at,
  });
  return expired.status === "expired" ? expired.current : workflow;
}

async function reconcileRun(
  scope: RequestContext,
  runtime: WorkflowRouteRuntime,
  input: DurableWorkflowRead,
  actorId: string,
  at: number,
): Promise<{ workflow: DurableWorkflowRead; job?: TestJob }> {
  let workflow = await expireIfNeeded(scope, input, actorId, at);
  if (workflow.record.status === "expired") return { workflow };
  let job = scopedJob(scope, runtime, workflow);
  if (job && !jobIsAccessible(scope, job)) assertJobAccess(scope, job);
  if (!job && workflow.record.resource === undefined && workflow.record.kind === "run-test") {
    const correlated = runtime
      .listJobs(100)
      .filter((candidate) => runIdentityFromJob(workflow.record, candidate) !== undefined);
    const matches = correlated.filter((candidate) => jobIsAccessible(scope, candidate));
    if (correlated.length > 0 && matches.length === 0) {
      // A workflow id is only a lookup key. Refuse before changing the record
      // when the only correlated resources belong to another principal.
      assertJobAccess(scope, correlated[0]);
    }
    if (matches.length === 1) {
      job = matches[0]!;
      const attached = await runtime.transitionWorkflow({
        organizationId: scope.organizationId,
        projectId: scope.projectId,
        workflowId: workflow.record.workflowId,
        expectedVersion: workflow.record.version,
        actorId,
        transition: "run-reconciled",
        status: terminalJobStatuses.has(job.status) ? "terminal" : "active",
        resource: { kind: "job", id: job.id },
        frozenIdentity: runIdentityFromJob(workflow.record, job)!,
        at,
      });
      if (attached.status === "updated") workflow = attached.workflow;
      else if ("current" in attached) {
        workflow = attached.current;
        job = scopedJob(scope, runtime, workflow);
      }
    } else if (matches.length > 1 && workflow.record.status === "active") {
      const ambiguous = await transitionDurableWorkflow({
        organizationId: scope.organizationId,
        projectId: scope.projectId,
        workflowId: workflow.record.workflowId,
        expectedVersion: workflow.record.version,
        actorId,
        transition: "run-reconciliation-ambiguous",
        status: "needs-attention",
        at,
      });
      if (ambiguous.status === "updated") workflow = ambiguous.workflow;
    }
  }
  if (
    job &&
    terminalJobStatuses.has(job.status) &&
    workflow.record.status !== "terminal" &&
    workflow.record.status !== "expired"
  ) {
    const terminal = await transitionDurableWorkflow({
      organizationId: scope.organizationId,
      projectId: scope.projectId,
      workflowId: workflow.record.workflowId,
      expectedVersion: workflow.record.version,
      actorId,
      transition: `run-${job.status}`,
      status: "terminal",
      resource: { kind: "job", id: job.id },
      frozenIdentity: runIdentityFromJob(workflow.record, job),
      at,
    });
    if (terminal.status === "updated") workflow = terminal.workflow;
    else if ("current" in terminal) workflow = terminal.current;
  }
  return { workflow, ...(job ? { job } : {}) };
}

type WorkflowRequest = {
  method: string;
  pathname: string;
  request: http.IncomingMessage;
  response: http.ServerResponse;
  scope: RequestContext;
  runtime?: Partial<WorkflowRouteRuntime>;
};

export type WorkflowTransition = {
  input: WorkflowRequest;
  runtime: WorkflowRouteRuntime;
  current: DurableWorkflowRead;
  body: OperationInput<"workflow.transition">;
  actorId: string;
  at: number;
};

async function loadScopedWorkflow(
  scope: RequestContext,
  runtime: WorkflowRouteRuntime,
  workflowId: string,
  actorId: string,
) {
  const stored = await readDurableWorkflow({
    organizationId: scope.organizationId,
    projectId: scope.projectId,
    workflowId,
  });
  if (!stored) workflowNotFound();
  if (stored.record.kind === "author-test") {
    const frozen = jsonRecord(stored.record.frozenIdentity);
    if (!frozen || frozen.actorId !== actorId) workflowNotFound();
  }
  const repeatCampaign =
    stored.record.kind === "repeat-test"
      ? await assertRepeatWorkflowAccess(scope, runtime, stored, actorId)
      : undefined;
  return { stored, repeatCampaign };
}

export async function handleWorkflowRoute(input: WorkflowRequest): Promise<boolean> {
  const runtime = { ...defaultRuntime, ...input.runtime };
  const actorId = currentOperationContext()?.actorId ?? input.scope.subject;
  const at = runtime.now();

  if (
    await handleWorkflowCreateRoute({
      ...input,
      runtime,
      actorId,
      at,
    })
  )
    return true;

  const workflowMatch = matchPath(input.pathname, "/workflows/:workflowId");
  if (input.method === "GET" && workflowMatch) {
    const { stored, repeatCampaign } = await loadScopedWorkflow(
      input.scope,
      runtime,
      workflowMatch.workflowId!,
      actorId,
    );
    const reconciled =
      stored.record.kind === "author-test"
        ? await reconcileAuthoring(input.scope, runtime, stored, actorId, at)
        : stored.record.kind === "repeat-test"
          ? await reconcileRepeat(input.scope, runtime, stored, actorId, at, repeatCampaign)
          : await reconcileRun(input.scope, runtime, stored, actorId, at);
    if ("job" in reconciled && reconciled.job) assertJobAccess(input.scope, reconciled.job);
    recordAudit(input.scope, {
      action: "workflow.read",
      resource: reconciled.workflow.record.workflowId,
      result: "allow",
    });
    json(input.response, 200, reconciled);
    return true;
  }

  const transitionMatch = matchPath(input.pathname, "/workflows/:workflowId/transitions");
  if (input.method === "POST" && transitionMatch) {
    const body = await parseJsonOperationInput(
      input.request,
      "workflow.transition",
      new URL(input.request.url ?? input.pathname, "http://relay.local"),
      { workflowId: transitionMatch.workflowId! },
    );
    const { stored, repeatCampaign } = await loadScopedWorkflow(
      input.scope,
      runtime,
      transitionMatch.workflowId!,
      actorId,
    );
    const current = await expireIfNeeded(input.scope, stored, actorId, at);
    if (current.record.status === "expired") throw new HttpError(410, "Workflow expired");
    if (current.record.version !== body.expectedVersion) {
      throw new HttpError(409, "Workflow version changed", { workflow: current });
    }
    if (current.record.kind === "repeat-test") {
      const repeatActions = new Set([
        "reserve-repeat-pilot",
        "attach-repeat",
        "reserve-repeat-resume",
        "complete-repeat-resume",
        "reserve-repeat-cancel",
        "complete-repeat-cancel",
      ]);
      if (!repeatActions.has(body.action)) {
        throw new HttpError(409, "This transition does not apply to Repeat");
      }
      const result = await transitionRepeatWorkflow({
        scope: input.scope,
        runtime,
        workflow: current,
        body: body as RepeatWorkflowTransitionInput,
        actorId,
        at,
        ...(repeatCampaign ? { knownCampaign: repeatCampaign } : {}),
      });
      json(input.response, 200, result);
      return true;
    }
    const transition = { input, runtime, current, body, actorId, at };
    return current.record.kind === "author-test"
      ? transitionAuthoring(transition)
      : transitionRun(transition);
  }
  return false;
}

async function transitionRun({
  input,
  runtime,
  current,
  body,
  actorId,
  at,
}: WorkflowTransition): Promise<boolean> {
  if (current.record.kind !== "run-test") {
    throw new HttpError(409, "This workflow kind is not supported yet");
  }

  if (body.action === "abandon-run") {
    if (
      current.record.status !== "active" ||
      current.record.lastTransition !== "created" ||
      current.record.resource
    ) {
      throw new HttpError(409, "Only an unattached Run reservation can be abandoned");
    }
    const abandoned = await transitionDurableWorkflow({
      organizationId: input.scope.organizationId,
      projectId: input.scope.projectId,
      workflowId: current.record.workflowId,
      expectedVersion: body.expectedVersion,
      actorId,
      transition: "run-abandoned",
      status: "terminal",
      resolution: { kind: "abandoned", reason: body.reason!, at },
      at,
    });
    if (abandoned.status !== "updated")
      throw new HttpError(409, "Workflow version changed", {
        workflow: "current" in abandoned ? abandoned.current : undefined,
      });
    recordAudit(input.scope, {
      action: "workflow.transition",
      resource: current.record.workflowId,
      result: "allow",
    });
    json(input.response, 200, { workflow: abandoned.workflow });
    return true;
  }

  if (body.action === "attach-run") {
    const job = runtime.getJob(body.jobId!);
    assertJobAccess(input.scope, job);
    const frozenIdentity = job ? runIdentityFromJob(current.record, job) : undefined;
    if (!job || !frozenIdentity) throw new HttpError(409, "Job does not match this workflow");
    const attached = await transitionDurableWorkflow({
      organizationId: input.scope.organizationId,
      projectId: input.scope.projectId,
      workflowId: current.record.workflowId,
      expectedVersion: body.expectedVersion,
      actorId,
      transition: "run-attached",
      status: terminalJobStatuses.has(job.status) ? "terminal" : "active",
      resource: { kind: "job", id: job.id },
      frozenIdentity,
      at,
    });
    if (attached.status !== "updated") {
      throw new HttpError(409, "Workflow version changed", {
        workflow: "current" in attached ? attached.current : undefined,
      });
    }
    json(input.response, 200, { workflow: attached.workflow, job });
    return true;
  }

  const job = scopedJob(input.scope, runtime, current);
  if (!job) {
    const reconciled = await reconcileRun(input.scope, runtime, current, actorId, at);
    throw new HttpError(409, "Workflow has no uniquely proven Run to cancel", {
      workflow: reconciled.workflow,
    });
  }
  assertJobAccess(input.scope, job);
  if (
    current.record.status === "needs-attention" ||
    current.record.lastTransition === "cancel-requested" ||
    current.record.lastTransition === "cancel-outcome-unknown"
  ) {
    const reconciled = await reconcileRun(input.scope, runtime, current, actorId, at);
    if (reconciled.workflow.record.status === "terminal") {
      json(input.response, 200, reconciled);
      return true;
    }
    throw new HttpError(409, "Cancellation outcome requires inspection; it will not be retried", {
      workflow: reconciled.workflow,
    });
  }
  if (terminalJobStatuses.has(job.status)) {
    const reconciled = await reconcileRun(input.scope, runtime, current, actorId, at);
    json(input.response, 200, reconciled);
    return true;
  }
  const targetId = job.browserTargetId ?? job.serial;
  if (!targetId) throw new HttpError(409, "Run target is unavailable for cancellation");
  await runtime.assertTargetControl(input.scope, targetId);
  const reserved = await transitionDurableWorkflow({
    organizationId: input.scope.organizationId,
    projectId: input.scope.projectId,
    workflowId: current.record.workflowId,
    expectedVersion: body.expectedVersion,
    actorId,
    transition: "cancel-requested",
    status: "active",
    resource: { kind: "job", id: job.id },
    at,
  });
  if (reserved.status !== "updated") {
    throw new HttpError(409, "Workflow version changed before cancellation");
  }
  let cancelled: TestJob;
  try {
    cancelled = runtime.cancelJob(job.id);
  } catch (error) {
    await transitionDurableWorkflow({
      organizationId: input.scope.organizationId,
      projectId: input.scope.projectId,
      workflowId: current.record.workflowId,
      expectedVersion: reserved.workflow.record.version,
      actorId,
      transition: "cancel-outcome-unknown",
      status: "needs-attention",
      resource: { kind: "job", id: job.id },
      at: runtime.now(),
    });
    throw new HttpError(
      409,
      error instanceof Error ? error.message : "Cancellation outcome is unknown",
    );
  }
  const committed = await transitionDurableWorkflow({
    organizationId: input.scope.organizationId,
    projectId: input.scope.projectId,
    workflowId: current.record.workflowId,
    expectedVersion: reserved.workflow.record.version,
    actorId,
    transition: "run-cancelled",
    status: terminalJobStatuses.has(cancelled.status) ? "terminal" : "needs-attention",
    resource: { kind: "job", id: cancelled.id },
    frozenIdentity: runIdentityFromJob(current.record, cancelled),
    at: runtime.now(),
  });
  if (committed.status !== "updated") {
    throw new HttpError(409, "Cancellation completed but workflow reconciliation changed");
  }
  recordAudit(input.scope, {
    action: "workflow.cancel",
    resource: current.record.workflowId,
    result: "allow",
  });
  json(input.response, 200, { workflow: committed.workflow, job: cancelled });
  return true;
}
