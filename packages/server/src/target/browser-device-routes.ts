import {
  BrowserDeviceConflictError,
  BrowserDeviceInputOverloadedError,
  BrowserMutationOutcomeUnknownError,
  BrowserSupervisionRequiredError,
  browserCaseProfileForTarget,
  captureBrowserDeviceFrame,
  controlBrowserDevice,
  currentOperationContext,
  inspectBrowserDevice,
  listDeviceLeases,
  now,
  openBrowserDeviceSession,
  readTarget,
} from "@relay/core";
import {
  browserDeviceControlInputSchema,
  browserDeviceBinaryFrameMetadataSchema,
  browserDeviceFrameInputSchema,
  browserDeviceInspectInputSchema,
  browserDeviceOpenInputSchema,
  BROWSER_DEVICE_BINARY_FRAME_CONTENT_TYPE,
  MAX_BROWSER_DEVICE_BINARY_FRAME_BYTES,
  MAX_BROWSER_DEVICE_BINARY_METADATA_BYTES,
  compileBrowserEnvironment,
  type BrowserDeviceFrame,
  type BrowserDeviceSession,
} from "@relay/protocol";
import { applyLaneToBrowserOpenOrThrow } from "../lane-run-route.js";
import {
  assertTargetControl,
  assertTargetLease,
  assertTargetObservation,
  targetLeaseBelongsToCaller,
} from "../access-control.js";
import { CORS_HEADERS, HttpError, json, matchPath, parseJsonBody } from "../http.js";
import type { RequestContext } from "../security.js";
import type { TargetRouteContext } from "./target-routes.js";

async function browserOwnership(
  scope: RequestContext,
  targetId: string,
): Promise<BrowserDeviceSession["ownership"]> {
  const operation = currentOperationContext();
  const at = now();
  const active = (await listDeviceLeases(scope.projectId)).find(
    (lease) => lease.deviceSerial === targetId && lease.status === "leased" && lease.expiresAt > at,
  );
  if (!active) return "available";
  return operation && targetLeaseBelongsToCaller(scope, active, operation.actorId)
    ? "controlled"
    : "occupied";
}

async function withOwnership(
  scope: RequestContext,
  session: Omit<BrowserDeviceSession, "ownership">,
): Promise<BrowserDeviceSession> {
  return { ...session, ownership: await browserOwnership(scope, session.targetId) };
}

export function throwBrowserDeviceError(error: unknown): never {
  if (error instanceof BrowserDeviceInputOverloadedError) {
    throw new HttpError(429, error.message, {
      code: error.code,
      pending: error.pending,
      limit: error.limit,
      retryable: true,
    });
  }
  if (error instanceof BrowserDeviceConflictError) {
    throw new HttpError(409, error.message, {
      code: error.code,
      ...(error.currentSequence === undefined ? {} : { currentSequence: error.currentSequence }),
    });
  }
  if (error instanceof BrowserMutationOutcomeUnknownError) {
    throw new HttpError(409, error.message, {
      code: "BROWSER_MUTATION_OUTCOME_UNKNOWN",
      mutationId: error.mutationId,
      recovery:
        "Capture the current page and reconcile the mutation outcome before issuing another browser input.",
    });
  }
  if (error instanceof BrowserSupervisionRequiredError) {
    throw new HttpError(503, error.message, {
      code: "BROWSER_SUPERVISION_REQUIRED",
      recovery: "Restart Relay so the durable target supervisor is available.",
    });
  }
  throw error;
}

export function browserFramePayload(
  session: BrowserDeviceSession,
  frame: BrowserDeviceFrame,
  afterSequence?: number,
) {
  const dropped = afterSequence === undefined ? 0 : frame.sequence - afterSequence - 1;
  return {
    session,
    frame,
    ...(dropped > 0 ? { gap: { afterSequence, currentSequence: frame.sequence, dropped } } : {}),
  };
}

export function encodeBrowserFrame(payload: ReturnType<typeof browserFramePayload>): Buffer {
  const { base64, ...frame } = payload.frame;
  const bytes = Buffer.from(base64, "base64");
  if (bytes.byteLength !== frame.bytes) {
    throw new HttpError(502, "Browser Device frame bytes do not match their metadata");
  }
  if (bytes.byteLength > MAX_BROWSER_DEVICE_BINARY_FRAME_BYTES) {
    throw new HttpError(413, "Browser Device frame is too large for binary transport");
  }

  const metadata = browserDeviceBinaryFrameMetadataSchema.parse({
    schemaVersion: 1,
    transport: "binary",
    ...payload,
    frame,
  });
  const metadataBytes = Buffer.from(JSON.stringify(metadata), "utf8");
  if (metadataBytes.byteLength > MAX_BROWSER_DEVICE_BINARY_METADATA_BYTES) {
    throw new HttpError(502, "Browser Device frame metadata is too large for binary transport");
  }
  const envelope = Buffer.allocUnsafe(4 + metadataBytes.byteLength + bytes.byteLength);
  envelope.writeUInt32BE(metadataBytes.byteLength, 0);
  metadataBytes.copy(envelope, 4);
  bytes.copy(envelope, 4 + metadataBytes.byteLength);
  return envelope;
}

async function sendBrowserFrame(
  { scope, url, response: res }: TargetRouteContext,
  targetId: string,
  binary: boolean,
) {
  assertTargetObservation(scope, targetId);
  const afterRaw = url.searchParams.get("afterSequence");
  const { afterSequence } = browserDeviceFrameInputSchema.parse({
    targetId,
    ...(afterRaw === null ? {} : { afterSequence: afterRaw }),
  });
  try {
    const result = await captureBrowserDeviceFrame(targetId);
    const session = await withOwnership(scope, result.session);

    const payload = browserFramePayload(session, result.frame, afterSequence);
    if (!binary) return json(res, 200, payload);
    const envelope = encodeBrowserFrame(payload);
    res.writeHead(200, {
      "Content-Type": BROWSER_DEVICE_BINARY_FRAME_CONTENT_TYPE,
      "Content-Length": envelope.byteLength,
      "Cache-Control": "no-store",
      "X-Relay-Browser-Device-Transport": "binary",
      ...CORS_HEADERS,
    });
    res.end(envelope);
  } catch (error) {
    throwBrowserDeviceError(error);
  }
}

async function openBrowserDevice(
  { request: req, response: res, scope }: TargetRouteContext,
  targetId: string,
  target: NonNullable<Awaited<ReturnType<typeof readTarget>>>,
) {
  await assertTargetControl(scope, targetId);
  const parsed = browserDeviceOpenInputSchema.parse({
    targetId,
    ...((await parseJsonBody(req)) as object),
  });
  const base = browserCaseProfileForTarget(target);
  const profile = parsed.environment
    ? compileBrowserEnvironment({ ...base, ...parsed.environment })
    : base;
  const deviceLane = parsed.laneId
    ? await applyLaneToBrowserOpenOrThrow({
        projectId: scope.projectId,
        laneId: parsed.laneId,
        targetId,
      })
    : undefined;
  const session = await openBrowserDeviceSession(targetId, profile, {
    ...(parsed.authenticationFixtureId
      ? { authenticationFixtureId: parsed.authenticationFixtureId }
      : deviceLane?.authenticationFixtureId
        ? { authenticationFixtureId: deviceLane.authenticationFixtureId }
        : profile.authenticationFixtureId
          ? { authenticationFixtureId: profile.authenticationFixtureId }
          : {}),
    ...(parsed.signedOut ? { signedOut: true } : {}),
    ...(parsed.sessionId ? { sessionId: parsed.sessionId } : {}),
    ...(deviceLane?.unsignedLaneId ? { unsignedLaneId: deviceLane.unsignedLaneId } : {}),
    projectId: scope.projectId,
  });
  json(res, 200, { session: await withOwnership(scope, session) });
}

async function inspectDevice({ response: res, scope, url }: TargetRouteContext, targetId: string) {
  assertTargetObservation(scope, targetId);
  const parsed = browserDeviceInspectInputSchema.parse({
    targetId,
    sessionId: url.searchParams.get("sessionId"),
    pageId: url.searchParams.get("pageId"),
    expectedSequence: url.searchParams.get("expectedSequence"),
  });
  try {
    json(res, 200, await inspectBrowserDevice(targetId, parsed));
  } catch (error) {
    throwBrowserDeviceError(error);
  }
}

async function controlDevice(
  { request: req, response: res, scope }: TargetRouteContext,
  targetId: string,
) {
  const lease = await assertTargetControl(scope, targetId);
  const parsed = browserDeviceControlInputSchema.parse({
    targetId,
    ...((await parseJsonBody(req)) as object),
  });
  try {
    const result = await controlBrowserDevice(targetId, parsed.input, () =>
      assertTargetLease(scope, targetId, lease.id),
    );
    json(res, 200, {
      ok: true,
      session: await withOwnership(scope, result.session),
      ...(result.resolution ? { resolution: result.resolution } : {}),
      ...(result.tools ? { tools: result.tools } : {}),
    });
  } catch (error) {
    throwBrowserDeviceError(error);
  }
}

const routes = [
  ["POST", "/targets/:id/browser-device", openBrowserDevice],
  ["POST", "/targets/:id/browser-device/input", controlDevice],
  ["GET", "/targets/:id/browser-device/inspect", inspectDevice],
  [
    "GET",
    "/targets/:id/browser-device/frame",
    (context: TargetRouteContext, targetId: string) => sendBrowserFrame(context, targetId, false),
  ],
  [
    "GET",
    "/targets/:id/browser-device/frame.bin",
    (context: TargetRouteContext, targetId: string) => sendBrowserFrame(context, targetId, true),
  ],
] as const;

export async function handleBrowserDeviceRoute(context: TargetRouteContext): Promise<boolean> {
  for (const [method, path, handle] of routes) {
    if (method !== context.method) continue;
    const match = matchPath(context.pathname, path);
    if (!match) continue;
    const targetId = match.id!;
    const target = await readTarget(targetId);
    if (!target?.browser) throw new HttpError(404, "Managed browser target not found");
    await handle(context, targetId, target);
    return true;
  }
  return false;
}
