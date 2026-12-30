import type http from "node:http";
import {
  browserCaseProfileForTarget,
  closeBrowserDeviceSession,
  deleteTarget,
  listBrowserAuthenticationFixtures,
  listTargets,
  openBrowserTarget,
  preflightTargetCached,
  readTarget,
  saveBrowserTarget,
} from "@relay/core";
import {
  browserAuthenticationFixtureReferenceSchema,
  type BrowserEnvironmentInput,
  type BrowserViewport,
} from "@relay/protocol";
import { applyLaneToBrowserOpenOrThrow } from "../lane-run-route.js";
import { assertTargetControl } from "../access-control.js";
import { HttpError, json, matchPath, parseJsonBody } from "../http.js";
import type { RequestContext } from "../security.js";
import { handleBrowserAuthRoute } from "../browser/browser-auth-routes.js";
import { handleBrowserDeviceRoute } from "./browser-device-routes.js";

export type TargetRouteContext = {
  method: string;
  pathname: string;
  url: URL;
  request: http.IncomingMessage;
  response: http.ServerResponse;
  scope: RequestContext;
};

async function saveTargetBrowserEnvironment(
  target: NonNullable<Awaited<ReturnType<typeof readTarget>>>,
  environment: BrowserEnvironmentInput,
) {
  if (!target.browser) throw new HttpError(404, "Managed browser target not found");
  return saveBrowserTarget({
    id: target.id,
    name: target.name,
    startUrl: target.browser.startUrl,
    headless: target.browser.headless,
    viewport: environment.viewport,
    environment,
    profileRetention: target.browser.profileRetention,
  });
}

export async function handleTargetRoute(context: TargetRouteContext): Promise<boolean> {
  const { method, pathname, url, request: req, response: res, scope } = context;
  if (await handleBrowserAuthRoute({ method, pathname, request: req, response: res, scope })) {
    return true;
  }

  if (method === "GET" && pathname === "/targets") {
    json(res, 200, { targets: await listTargets() });
    return true;
  }

  if (method === "POST" && pathname === "/targets") {
    const body = (await parseJsonBody(req)) as {
      id?: string;
      name?: string;
      startUrl?: string;
      headless?: boolean;
      viewport?: BrowserViewport;
      environment?: BrowserEnvironmentInput;
      profileRetention?: "retain" | "ephemeral";
    };
    if (!body.name || !body.startUrl) throw new HttpError(400, "name and startUrl are required");
    json(res, 201, {
      target: await saveBrowserTarget({
        id: body.id,
        name: body.name,
        startUrl: body.startUrl,
        headless: body.headless,
        viewport: body.viewport,
        environment: body.environment,
        profileRetention: body.profileRetention,
      }),
    });
    return true;
  }

  const targetMatch = matchPath(pathname, "/targets/:id");
  if (method === "DELETE" && targetMatch) {
    await closeBrowserDeviceSession(targetMatch.id!);
    await deleteTarget(targetMatch.id!);
    json(res, 200, { ok: true });
    return true;
  }

  const targetPreflightMatch = matchPath(pathname, "/targets/:id/preflight");
  if (method === "POST" && targetPreflightMatch) {
    const target = await readTarget(targetPreflightMatch.id!);
    if (!target) throw new HttpError(404, "Target not found");
    const fresh = url.searchParams.get("fresh") === "1";
    json(res, 200, { preflight: await preflightTargetCached(target, { fresh }) });
    return true;
  }

  const targetOpenMatch = matchPath(pathname, "/targets/:id/open");
  if (method === "POST" && targetOpenMatch) {
    return openTarget(context, targetOpenMatch.id!);
  }
  return handleBrowserDeviceRoute(context);
}

async function openTarget(context: TargetRouteContext, targetId: string): Promise<boolean> {
  const { request: req, response: res, scope } = context;
  const target = await readTarget(targetId);
  if (!target) throw new HttpError(404, "Target not found");
  if (target.kind !== "browser") throw new HttpError(400, "Target is not a browser");
  await assertTargetControl(scope, target.id);
  const body = (await parseJsonBody(req)) as {
    laneId?: unknown;
    authenticationFixtureReference?: unknown;
    signedOut?: unknown;
    presentation?: unknown;
  };
  const laneId = typeof body.laneId === "string" ? body.laneId.trim() : "";
  const lane = laneId
    ? await applyLaneToBrowserOpenOrThrow({
        projectId: scope.projectId,
        laneId,
        targetId: target.id,
      })
    : undefined;
  const authenticationFixtureReference =
    typeof body.authenticationFixtureReference === "string"
      ? browserAuthenticationFixtureReferenceSchema.parse(body.authenticationFixtureReference)
      : undefined;
  const signedOut = body.signedOut === true;
  if (
    body.presentation !== undefined &&
    body.presentation !== "embedded" &&
    body.presentation !== "external"
  ) {
    throw new HttpError(400, "Choose embedded or external browser presentation.");
  }
  if (authenticationFixtureReference && signedOut) {
    throw new HttpError(400, "Choose an account fixture or attested signed-out, not both.");
  }
  const profile = browserCaseProfileForTarget(target);
  if (!lane && authenticationFixtureReference) {
    const fixtures = await listBrowserAuthenticationFixtures({
      projectId: scope.projectId,
      targetId: target.id,
    });
    const fixture = fixtures.find((item) => item.reference === authenticationFixtureReference);
    if (!fixture || fixture.revokedAt) {
      throw new HttpError(409, "That account fixture is not available on this Browser.");
    }
    await saveTargetBrowserEnvironment(target, {
      ...profile,
      authenticationFixtureId: fixture.reference,
    });
  } else if (!lane && signedOut) {
    if (target.browser?.profileRetention === "retain") {
      throw new HttpError(
        409,
        "A persistent Browser cannot attest a clean signed-out session. Use an ephemeral Browser.",
      );
    }
    const { authenticationFixtureId: _active, ...environment } = profile;
    await saveTargetBrowserEnvironment(target, environment);
  }
  const session = await openBrowserTarget(target.id, {
    projectId: scope.projectId,
    ...(body.presentation ? { presentation: body.presentation } : {}),
    ...(lane?.laneId ? { laneId: lane.laneId } : {}),
    ...(lane?.unsignedLaneId ? { unsignedLaneId: lane.unsignedLaneId } : {}),
    ...(lane?.authenticationFixtureId
      ? { authenticationFixtureId: lane.authenticationFixtureId }
      : authenticationFixtureReference && !lane
        ? { authenticationFixtureId: authenticationFixtureReference }
        : {}),
    ...(signedOut && !lane ? { signedOut: true as const } : {}),
  });
  json(res, 200, {
    session: {
      ...session,
      ...(authenticationFixtureReference && !lane
        ? { authenticationFixtureId: authenticationFixtureReference }
        : {}),
      ...(signedOut && !lane ? { signedOut: true as const } : {}),
    },
  });
  return true;
}
