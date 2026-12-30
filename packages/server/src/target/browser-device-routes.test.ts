import assert from "node:assert/strict";
import test from "node:test";
import {
  BrowserDeviceConflictError,
  BrowserDeviceInputOverloadedError,
  BrowserMutationOutcomeUnknownError,
  BrowserSupervisionRequiredError,
} from "@relay/core";
import {
  browserDeviceBinaryFrameMetadataSchema,
  compileBrowserEnvironment,
  type BrowserDeviceSession,
  type BrowserDeviceFrame,
} from "@relay/protocol";
import { HttpError } from "../http-error.js";
import {
  browserFramePayload,
  encodeBrowserFrame,
  throwBrowserDeviceError,
} from "./browser-device-routes.js";

const session: BrowserDeviceSession = {
  schemaVersion: 1,
  sessionId: "session-1",
  targetId: "browser-1",
  status: "streaming",
  ownership: "controlled",
  sequence: 4,
  activePageId: "page-1",
  pages: [
    {
      id: "page-1",
      kind: "page",
      title: "Café",
      url: "https://example.test/",
      active: true,
      closed: false,
    },
  ],
  profile: compileBrowserEnvironment({ viewport: { width: 800, height: 600 } }),
  startedAt: 1,
};
const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
const frame: BrowserDeviceFrame = {
  sessionId: session.sessionId,
  sequence: session.sequence,
  pageId: session.activePageId,
  pageUrl: session.pages[0]!.url,
  visualFingerprint: "sha256-frame",
  capturedAt: 2,
  mime: "image/jpeg",
  base64: bytes.toString("base64"),
  bytes: bytes.length,
  width: 800,
  height: 600,
};

test("binary and JSON browser frames preserve the same session, sequence gaps and raster", () => {
  for (const after of [undefined, 0, 3, 4, 7]) {
    const payload = browserFramePayload(session, frame, after);
    const expected = after === 0 ? { afterSequence: 0, currentSequence: 4, dropped: 3 } : undefined;
    assert.deepEqual(payload.gap, expected);
    const binary = encodeBrowserFrame(payload);
    const end = 4 + binary.readUInt32BE(0);
    const metadata = browserDeviceBinaryFrameMetadataSchema.parse(
      JSON.parse(binary.toString("utf8", 4, end)),
    );
    assert.deepEqual(metadata.session, session);
    assert.deepEqual(metadata.gap, expected);
    assert.deepEqual({ ...metadata.frame, base64: binary.subarray(end).toString("base64") }, frame);
  }
  assert.throws(() => encodeBrowserFrame(browserFramePayload(session, { ...frame, bytes: 1 })), {
    status: 502,
  });
});

test("browser errors preserve retry limits, sequence and mutation receipts", () => {
  for (const [error, status, body] of [
    [
      new BrowserDeviceConflictError("BROWSER_STALE_INPUT", "stale", 0),
      409,
      { code: "BROWSER_STALE_INPUT", currentSequence: 0 },
    ],
    [
      new BrowserDeviceInputOverloadedError("target", 7, 7),
      429,
      { code: "BROWSER_INPUT_OVERLOADED", pending: 7, limit: 7, retryable: true },
    ],
    [
      new BrowserMutationOutcomeUnknownError("target", "mutation-1", new Error("connection lost")),
      409,
      { code: "BROWSER_MUTATION_OUTCOME_UNKNOWN", mutationId: "mutation-1" },
    ],
    [new BrowserSupervisionRequiredError("target"), 503, { code: "BROWSER_SUPERVISION_REQUIRED" }],
  ] as const) {
    assert.throws(
      () => throwBrowserDeviceError(error),
      (mapped: unknown) => {
        assert.ok(mapped instanceof HttpError);
        assert.equal(mapped.status, status);
        for (const [key, value] of Object.entries(body)) assert.equal(mapped.body?.[key], value);
        return true;
      },
    );
  }
  const unexpected = new Error("BROWSER_INPUT_OVERLOADED");
  assert.throws(
    () => throwBrowserDeviceError(unexpected),
    (error: unknown) => error === unexpected,
  );
});
