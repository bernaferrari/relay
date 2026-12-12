import { dispatchRecordingInput } from "./recording-input-outcome";
import { ApiError } from "@relay/client";
import type { BrowserDeviceSession } from "@relay/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { browserPreviewInput, createLiveTargetSession } from "./live-target-session";

const target = { kind: "browser", platform: "browser", targetId: "browser-1" } as const;

function session(): BrowserDeviceSession {
  return {
    schemaVersion: 1,
    sessionId: "session-1",
    targetId: target.targetId,
    status: "streaming",
    ownership: "controlled",
    sequence: 1,
    activePageId: "page-1",
    pages: [
      {
        id: "page-1",
        kind: "page",
        title: "Relay",
        url: "https://relay.test",
        active: true,
        closed: false,
      },
    ],
    profile: {
      schemaVersion: 1,
      engine: "chromium",
      viewport: { width: 320, height: 240 },
      deviceScaleFactor: 1,
      mobile: false,
      touch: false,
      locale: "en-US",
      timezoneId: "UTC",
      colorScheme: "no-preference",
      reducedMotion: "no-preference",
      permissions: [],
      offline: false,
      environmentRevision: "test",
    },
    startedAt: 1,
    frameCapturedAt: 2,
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("live target session", () => {
  it("keeps frame delivery out of subscribed snapshots and paints through the imperative mount", async () => {
    const currentSession = session();
    const frame = {
      sessionId: currentSession.sessionId,
      sequence: 1,
      pageId: "page-1",
      pageUrl: "https://relay.test",
      visualFingerprint: "fingerprint-1",
      capturedAt: 2,
      mime: "image/jpeg" as const,
      base64: "AQI=",
      bytes: 2,
      width: 320,
      height: 240,
    };
    let binaryRequests = 0;
    let frameRequests = 0;
    const invoke = vi.fn(async (id: string) => {
      if (id === "target.browser-device.open") return { session: currentSession };
      if (id === "target.browser-device.frame") {
        frameRequests++;
        if (frameRequests === 3) {
          currentSession.profile.locale = "pt-BR";
          currentSession.profile.authenticationFixtureId = "account-checkout";
        }
        return { session: currentSession, frame: { ...frame, sequence: frameRequests } };
      }
      throw new Error(`unexpected operation ${id}`);
    });
    const client = {
      connection: { url: "http://relay.test" },
      invoke,
      binaryResource: vi.fn(async () => {
        binaryRequests += 1;
        throw new ApiError(404, "binary unavailable");
      }),
      openStream: vi.fn(),
    } as never;
    vi.stubGlobal("createImageBitmap", async () => ({
      width: 320,
      height: 240,
      close() {},
    }));
    const context = { drawImage: vi.fn() };
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => context,
    } as unknown as HTMLCanvasElement;
    const sessionController = createLiveTargetSession({
      client,
      target,
      identity: { signedOut: true, sessionId: "session-1" },
    });
    const snapshots: ReturnType<typeof sessionController.snapshot>[] = [];
    const unsubscribe = sessionController.subscribe((snapshot) => {
      snapshots.push(snapshot);
      if (snapshot.status === "streaming" && snapshot.frameSequence === 3)
        sessionController.close();
    });
    sessionController.mount(canvas);
    await vi.waitFor(() => expect(sessionController.snapshot().status).toBe("closed"));
    unsubscribe();

    expect(binaryRequests).toBe(3);
    expect(context.drawImage).toHaveBeenCalledTimes(3);
    expect(sessionController.snapshot()).not.toHaveProperty("frame");
    expect(snapshots.some((snapshot) => snapshot.status === "streaming")).toBe(true);
    expect(snapshots.find((snapshot) => snapshot.status === "streaming")?.browserContext).toEqual({
      sessionId: "session-1",
      pageUrl: "https://relay.test",
      engine: "chromium",
      viewport: { width: 320, height: 240 },
      locale: "en-US",
    });
    const streaming = snapshots.filter((snapshot) => snapshot.status === "streaming");
    expect(streaming[0]?.browserContext).toBe(streaming[1]?.browserContext);
    expect(streaming[2]?.browserContext).not.toBe(streaming[1]?.browserContext);
    expect(streaming[2]?.browserContext?.locale).toBe("pt-BR");
    expect(streaming[2]?.browserContext?.authenticationFixtureId).toBe("account-checkout");
    expect(streaming[0]?.browserContext?.locale).toBe("en-US");
    expect(sessionController.snapshot().browserContext).toBeUndefined();
    expect(invoke).toHaveBeenCalledWith("target.browser-device.open", {
      targetId: target.targetId,
      signedOut: true,
      sessionId: "session-1",
    });
    expect(invoke).toHaveBeenCalledWith("target.browser-device.frame", {
      targetId: target.targetId,
    });
  });

  it("binds browser input to the current frame and never acquires a lease", async () => {
    const currentSession = session();
    const frame = {
      sessionId: currentSession.sessionId,
      sequence: 1,
      pageId: "page-1",
      pageUrl: "https://relay.test",
      visualFingerprint: "fingerprint-1",
      capturedAt: 2,
      mime: "image/jpeg" as const,
      base64: "AQI=",
      bytes: 2,
      width: 320,
      height: 240,
    };
    const calls: unknown[][] = [];
    const client = {
      connection: { url: "http://relay.test" },
      invoke: vi.fn(async (id: string, value: unknown) => {
        calls.push([id, value]);
        if (id === "target.browser-device.open") return { session: currentSession };
        if (id === "target.browser-device.frame") return { session: currentSession, frame };
        if (id === "target.browser-device.control") return { ok: true, session: currentSession };
        throw new Error(`unexpected operation ${id}`);
      }),
      binaryResource: vi.fn(async () => {
        throw new ApiError(404, "binary unavailable");
      }),
      openStream: vi.fn(),
    } as never;
    vi.stubGlobal("createImageBitmap", async () => ({ width: 320, height: 240, close() {} }));
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ({ drawImage() {} }),
    } as unknown as HTMLCanvasElement;
    const interactions: unknown[] = [];
    const sessionController = createLiveTargetSession({
      client,
      target,
      onInteraction: (interaction) => void interactions.push(interaction),
    });
    const stop = sessionController.mount(canvas);
    await vi.waitFor(() => expect(sessionController.snapshot().status).toBe("streaming"));
    await sessionController.input({
      kind: "click",
      sessionId: currentSession.sessionId,
      pageId: "page-1",
      expectedSequence: 1,
      x: 20,
      y: 30,
    });
    for (const key of ["tab", "backspace", "enter"] as const) {
      await sessionController.input({ kind: "key", key });
    }
    stop();
    sessionController.close();

    expect(calls.some(([id]) => id === "lease.create")).toBe(false);
    expect(calls.some(([id]) => id === "target.browser-device.control")).toBe(false);
    expect(interactions).toEqual([
      {
        kind: "tap",
        target: {
          point: {
            x: 20,
            y: 30,
            referenceBounds: { width: 320, height: 240 },
            anchor: { horizontal: "left", vertical: "top" },
          },
        },
      },
      ...["Tab", "Backspace", "Enter"].map((key) => ({
        kind: "steps",
        steps: [{ kind: "press-key", key: key.toLowerCase() }],
        label: "Press " + key,
      })),
    ]);
  });

  it("routes keyboard Enter through recording authority without direct dispatch", async () => {
    const invoke = vi.fn();
    const onInteraction = vi.fn();
    const sessionController = createLiveTargetSession({
      client: {
        connection: { url: "http://relay.test" },
        invoke,
        binaryResource: vi.fn(),
        openStream: vi.fn(),
      } as never,
      target: { kind: "device", platform: "android", targetId: "emulator-5554" },
      onInteraction,
    });

    await sessionController.input({ kind: "key", key: "enter" });

    expect(onInteraction).toHaveBeenCalledWith({ kind: "device", action: "keyboard-enter" });
    expect(invoke).not.toHaveBeenCalled();
    sessionController.close();
  });

  it.each(["back", "home", "recents"] as const)(
    "routes Android %s through recording authority without direct dispatch",
    async (key) => {
      const invoke = vi.fn();
      const onInteraction = vi.fn();
      const sessionController = createLiveTargetSession({
        client: {
          connection: { url: "http://relay.test" },
          invoke,
          binaryResource: vi.fn(),
          openStream: vi.fn(),
        } as never,
        target: { kind: "device", platform: "android", targetId: "emulator-5554" },
        onInteraction,
      });

      await sessionController.input({ kind: "key", key });

      expect(onInteraction).toHaveBeenCalledWith({ kind: "key", key });
      expect(invoke).not.toHaveBeenCalled();
      sessionController.close();
    },
  );

  it.each(["back", "home", "recents"] as const)(
    "sends Android system %s in preview without a recording",
    async (key) => {
      const invoke = vi.fn();
      const onInteraction = vi.fn();
      const sessionController = createLiveTargetSession({
        client: {
          connection: { url: "http://relay.test" },
          invoke,
          binaryResource: vi.fn(),
          openStream: vi.fn(),
        } as never,
        target: { kind: "device", platform: "android", targetId: "emulator-5554" },
      });

      await sessionController.input({ kind: "key", key });

      expect(onInteraction).not.toHaveBeenCalled();
      expect(invoke).toHaveBeenCalledWith("target.interact", {
        serial: "emulator-5554",
        kind: "key",
        key,
      });
      sessionController.close();
    },
  );

  it("never bypasses recording authority for an unsupported input", async () => {
    const invoke = vi.fn();
    const client = {
      connection: { url: "http://relay.test" },
      invoke,
      binaryResource: vi.fn(),
      openStream: vi.fn(),
    } as never;
    const onInteraction = vi.fn();
    const sessionController = createLiveTargetSession({
      client,
      target: { kind: "device", platform: "android", targetId: "emulator-5554" },
      onInteraction,
    });

    await expect(
      sessionController.input({
        kind: "key",
        key: "backspace",
      }),
    ).rejects.toThrow("does not support recording");

    expect(onInteraction).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
    sessionController.close();
  });
});

it("converts scaled Android video points into observed device pixels before recording", async () => {
  const onInteraction = vi.fn();
  const invoke = vi.fn(async () => ({ bounds: { width: 1080, height: 2400 } }));
  const live = createLiveTargetSession({
    client: {
      connection: { url: "http://relay.test" },
      invoke,
      openStream: () => new Promise(() => {}),
      binaryResource: vi.fn(),
    } as never,
    target: { kind: "device", platform: "android", targetId: "emulator-5554" },
    onInteraction,
  });
  live.mount({ width: 488, height: 1080 } as HTMLCanvasElement);
  await live.input({ kind: "touch", action: "up", x: 244, y: 540 });
  expect(onInteraction).toHaveBeenCalledWith({
    kind: "tap",
    target: { point: { x: 540, y: 1200, anchor: { horizontal: "left", vertical: "top" } } },
  });
  expect(invoke).toHaveBeenCalledExactlyOnceWith("target.snapshot.capture", {
    serial: "emulator-5554",
  });
  live.close();
});

it("sends a complete normalized Android tap from the non-recording canvas", async () => {
  const invoke = vi.fn();
  const live = createLiveTargetSession({
    client: {
      connection: { url: "http://relay.test" },
      invoke,
      openStream: () => new Promise(() => {}),
      binaryResource: vi.fn(),
    } as never,
    target: { kind: "device", platform: "android", targetId: "emulator-5554" },
  });
  live.mount({ width: 488, height: 1080 } as HTMLCanvasElement);
  await live.input({ kind: "touch", action: "up", x: 244, y: 540 });
  expect(invoke.mock.calls).toEqual([
    ["target.touch", { serial: "emulator-5554", action: "down", x: 0.5, y: 0.5 }],
    ["target.touch", { serial: "emulator-5554", action: "up", x: 0.5, y: 0.5 }],
  ]);
  live.close();
});

it.each([
  ["first down", 0, "not-dispatched"],
  ["up after an applied down", 1, "unknown"],
] as const)(
  "keeps a rejected Android %s outcome precise",
  async (_label, successfulCalls, kind) => {
    const failure = new ApiError(409, "Live device control is not ready", {
      code: "ANDROID_LIVE_INPUT_NOT_DISPATCHED",
      dispatched: false,
    });
    const invoke = vi.fn();
    if (successfulCalls) invoke.mockResolvedValueOnce({ ok: true });
    invoke.mockRejectedValueOnce(failure);
    const live = createLiveTargetSession({
      client: {
        connection: { url: "http://relay.test" },
        invoke,
        openStream: () => new Promise(() => {}),
        binaryResource: vi.fn(),
      } as never,
      target: { kind: "device", platform: "android", targetId: "emulator-5554" },
    });
    live.mount({ width: 488, height: 1080 } as HTMLCanvasElement);
    const refresh = vi.fn();
    const outcome = await dispatchRecordingInput({
      send: () => live.input({ kind: "touch", action: "up", x: 244, y: 540 }),
      refresh,
    });
    expect(outcome.kind).toBe(kind);
    expect(invoke).toHaveBeenCalledTimes(successfulCalls + 1);
    expect(refresh).not.toHaveBeenCalled();
    if (kind === "not-dispatched") {
      expect(live.snapshot().status).toBe("degraded");
      expect(live.snapshot().issue).toContain("Reconnect");
    }
    live.close();
  },
);

it.each([
  new ApiError(409, "Live device control is not ready"),
  new ApiError(409, "Live device control is reconnecting"),
  new TypeError("Failed to fetch"),
])("retains unknown Android input without a typed no-dispatch receipt", async (failure) => {
  const invoke = vi.fn().mockRejectedValueOnce(failure);
  const live = createLiveTargetSession({
    client: {
      connection: { url: "http://relay.test" },
      invoke,
      openStream: () => new Promise(() => {}),
      binaryResource: vi.fn(),
    } as never,
    target: { kind: "device", platform: "android", targetId: "emulator-5554" },
  });
  live.mount({ width: 488, height: 1080 } as HTMLCanvasElement);
  const outcome = await dispatchRecordingInput({
    send: () => live.input({ kind: "touch", action: "up", x: 244, y: 540 }),
    refresh: vi.fn(),
  });
  expect(outcome.kind).toBe("unknown");
  expect(invoke).toHaveBeenCalledTimes(1);
  live.close();
});

it("uses pixel dimensions without accessibility and refuses input if both are unavailable", async () => {
  const onInteraction = vi.fn();
  let pixelsAvailable = true;
  const invoke = vi.fn(async (id: string) => {
    if (id === "target.snapshot.capture") throw new Error("Accessibility unavailable");
    return pixelsAvailable ? { width: 1080, height: 2400 } : {};
  });
  const live = createLiveTargetSession({
    client: {
      connection: { url: "http://relay.test" },
      invoke,
      openStream: () => new Promise(() => {}),
    } as never,
    target: { kind: "device", platform: "android", targetId: "emulator-5554" },
    onInteraction,
  });
  live.mount({ width: 488, height: 1080 } as HTMLCanvasElement);
  await live.input({ kind: "touch", action: "up", x: 244, y: 540 });
  expect(onInteraction).toHaveBeenCalledExactlyOnceWith({
    kind: "tap",
    target: { point: { x: 540, y: 1200, anchor: { horizontal: "left", vertical: "top" } } },
  });
  pixelsAvailable = false;
  const refresh = vi.fn();
  const outcome = await dispatchRecordingInput({
    send: () => live.input({ kind: "touch", action: "up", x: 244, y: 540 }),
    refresh,
  });
  expect(outcome.kind).toBe("not-dispatched");
  expect(onInteraction).toHaveBeenCalledTimes(1);
  expect(refresh).not.toHaveBeenCalled();
  live.close();
});

it("sends preview drags as touch swipes in device pixels, not mouse wheel events", async () => {
  const invoke = vi.fn(async (_operation: string) => ({ bounds: { width: 1080, height: 2400 } }));
  const live = createLiveTargetSession({
    client: {
      connection: { url: "http://relay.test" },
      invoke,
      openStream: () => new Promise(() => {}),
      binaryResource: vi.fn(),
    } as never,
    target: { kind: "device", platform: "android", targetId: "emulator-5554" },
  });
  live.mount({ width: 540, height: 1200 } as HTMLCanvasElement);
  await live.input({ kind: "scroll", x: 270, y: 1000, scrollX: 0, scrollY: -600 });
  expect(invoke).toHaveBeenLastCalledWith("target.interact", {
    serial: "emulator-5554",
    kind: "swipe",
    from: { x: 540, y: 2000 },
    to: { x: 540, y: 800 },
    durationMs: 300,
  });
  expect(invoke.mock.calls.some(([operation]) => operation === "target.scroll")).toBe(false);
  live.close();
});

it("recovers a transient Android stream connection failure within the retry budget", async () => {
  let attempts = 0;
  const payload = new Uint8Array([255]);
  const packet = new Uint8Array(16 + payload.length);
  packet[0] = 2; // JPEG packet
  new DataView(packet.buffer).setUint32(12, payload.length);
  packet.set(payload, 16);
  const client = {
    connection: { url: "http://relay.test" },
    invoke: vi.fn(),
    openStream: vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) throw new TypeError("NetworkError when fetching live preview");
      return {
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(packet);
            controller.close();
          },
        }),
      } as Response;
    }),
  } as never;
  vi.stubGlobal("createImageBitmap", async () => ({ width: 1, height: 1, close() {} }));
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({ drawImage() {} }),
  } as unknown as HTMLCanvasElement;
  const live = createLiveTargetSession({
    client,
    target: { kind: "device", platform: "android", targetId: "emulator-5554" },
  });
  const statuses: string[] = [];
  live.subscribe((snapshot) => statuses.push(snapshot.status));
  live.mount(canvas);
  await vi.waitFor(() => expect(statuses).toContain("streaming"));
  expect(attempts).toBe(2);
  expect(live.snapshot().status).toBe("offline");
  live.close();
});

it("does not retry a permanent Android stream error", async () => {
  const openStream = vi.fn(async () => {
    throw new ApiError(403, "Preview forbidden");
  });
  const live = createLiveTargetSession({
    client: { connection: { url: "http://relay.test" }, invoke: vi.fn(), openStream } as never,
    target: { kind: "device", platform: "android", targetId: "emulator-5554" },
  });
  live.mount({ width: 1, height: 1 } as HTMLCanvasElement);
  await vi.waitFor(() => expect(live.snapshot().status).toBe("degraded"));
  expect(openStream).toHaveBeenCalledOnce();
  live.close();
});

it("does not reopen an Android stream after close during retry backoff", async () => {
  const openStream = vi.fn(async () => {
    throw new TypeError("NetworkError when fetching live preview");
  });
  const live = createLiveTargetSession({
    client: { connection: { url: "http://relay.test" }, invoke: vi.fn(), openStream } as never,
    target: { kind: "device", platform: "android", targetId: "emulator-5554" },
  });
  live.mount({ width: 1, height: 1 } as HTMLCanvasElement);
  await vi.waitFor(() => expect(openStream).toHaveBeenCalledOnce());
  live.close();
  await new Promise((resolve) => setTimeout(resolve, 700));
  expect(openStream).toHaveBeenCalledOnce();
});

it("does not let a closed iOS JPEG decode overwrite its replacement preview", async () => {
  const packet = new Uint8Array(17);
  packet[0] = 2;
  new DataView(packet.buffer).setUint32(12, 1);
  const staleBitmap = { width: 640, height: 480, close: vi.fn() };
  const currentBitmap = { width: 320, height: 240, close: vi.fn() };
  let resolveStale!: (bitmap: typeof staleBitmap) => void;
  const decode = vi
    .fn(async () => currentBitmap)
    .mockImplementationOnce(() => new Promise((resolve) => (resolveStale = resolve)));
  vi.stubGlobal("createImageBitmap", decode);
  const drawImage = vi.fn();
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({ drawImage }),
  } as unknown as HTMLCanvasElement;
  const input = {
    target: { kind: "device", platform: "ios", targetId: "ipad" } as const,
    client: {
      connection: { url: "http://relay.test" },
      invoke: vi.fn(),
      openStream: async (_path: string, options: { signal: AbortSignal }) => ({
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(packet);
            options.signal.addEventListener("abort", () => controller.close(), { once: true });
          },
        }),
      }),
    } as never,
  };
  const previous = createLiveTargetSession(input);
  const replacement = createLiveTargetSession(input);
  try {
    previous.mount(canvas);
    await vi.waitFor(() => expect(decode).toHaveBeenCalledOnce());
    previous.close();
    replacement.mount(canvas);
    await vi.waitFor(() => expect(replacement.snapshot().status).toBe("streaming"));
    resolveStale(staleBitmap);
    await vi.waitFor(() => expect(staleBitmap.close).toHaveBeenCalledOnce());

    expect(drawImage).toHaveBeenCalledExactlyOnceWith(currentBitmap, 0, 0);
    expect(canvas.width).toBe(320);
    expect(canvas.height).toBe(240);
    expect(previous.snapshot().status).toBe("closed");
  } finally {
    previous.close();
    replacement.close();
  }
});

it("keeps an iOS preview closed when stream opening completes after close", async () => {
  let resolveStream!: (response: Response) => void;
  const openStream = vi.fn(() => new Promise<Response>((resolve) => (resolveStream = resolve)));
  const live = createLiveTargetSession({
    target: { kind: "device", platform: "ios", targetId: "ipad" },
    client: { connection: { url: "http://relay.test" }, invoke: vi.fn(), openStream } as never,
  });
  const getReader = vi.fn();
  live.mount({ width: 0, height: 0 } as HTMLCanvasElement);
  live.close();
  resolveStream({ body: { getReader } } as unknown as Response);
  await Promise.resolve();
  await Promise.resolve();

  expect(getReader).not.toHaveBeenCalled();
  expect(live.snapshot().status).toBe("closed");
  expect(openStream).toHaveBeenCalledOnce();
});

describe("browser preview gestures", () => {
  const frame = { sessionId: "session", pageId: "page", sequence: 42 };
  const binding = {
    sessionId: "session",
    pageId: "page",
    expectedSequence: 42,
    interaction: "direct" as const,
  };
  it("binds canvas clicks, typing and scrolling to the painted frame", () => {
    expect(browserPreviewInput({ kind: "navigate", url: "https://example.com/" }, frame)).toEqual({
      ...binding,
      kind: "navigate",
      url: "https://example.com/",
    });
    expect(browserPreviewInput({ kind: "history", direction: "forward" }, frame)).toEqual({
      ...binding,
      kind: "history",
      direction: "forward",
    });
    expect(browserPreviewInput({ kind: "touch", action: "up", x: 20, y: 30 }, frame)).toEqual({
      ...binding,
      coordinateFallback: "reviewed",
      interaction: "direct" as const,
      kind: "click",
      x: 20,
      y: 30,
    });
    expect(browserPreviewInput({ kind: "key", key: "enter", text: "hello" }, frame)).toEqual({
      ...binding,
      kind: "text",
      text: "hello",
    });
    expect(browserPreviewInput({ kind: "key", key: "enter" }, frame)).toEqual({
      ...binding,
      kind: "key",
      key: "Enter",
    });
    expect(
      browserPreviewInput({ kind: "scroll", x: 20, y: 30, scrollX: 0, scrollY: -100 }, frame),
    ).toEqual({ ...binding, kind: "wheel", x: 20, y: 30, deltaX: -0, deltaY: 100 });
  });
  it("does not grant fallback to an authored browser command", () => {
    const authored = { ...binding, kind: "click" as const, x: 20, y: 30 };
    expect(browserPreviewInput(authored, frame)).not.toHaveProperty("coordinateFallback");
  });
});

describe("browser accessibility frame alignment", () => {
  it("drops old labels when the next visible page rejects inspection", async () => {
    const currentSession = session();
    let sequence = 0;
    const invoke = vi.fn(async (id: string, value: { expectedSequence: number }) => {
      if (id === "target.browser-device.open") return { session: currentSession };
      if (id === "target.browser-device.frame")
        return {
          session: currentSession,
          frame: {
            sessionId: "session-1",
            pageId: "page-1",
            sequence: ++sequence,
            pageUrl: "https://relay.test",
            visualFingerprint: `page-${sequence}`,
            capturedAt: sequence,
            mime: "image/jpeg",
            base64: "AQI=",
            bytes: 2,
            width: 320,
            height: 240,
          },
        };
      if (id === "target.browser-device.inspect") {
        if (value.expectedSequence > 1) throw new Error("Page changed during inspection");
        return {
          overlay: {
            sessionId: "session-1",
            pageId: "page-1",
            sequence: 1,
            visualFingerprint: "page-1",
            candidates: [
              {
                role: "button",
                label: "Chat with ChatGPT",
                rect: { x: 20, y: 30, width: 100, height: 30 },
              },
            ],
          },
        };
      }
      throw new Error(`Unexpected ${id}`);
    });
    const controller = createLiveTargetSession({
      target,
      client: {
        connection: { url: "http://relay.test" },
        invoke,
        binaryResource: async () => {
          throw new ApiError(404, "binary unavailable");
        },
        openStream: vi.fn(),
      } as never,
    });
    vi.stubGlobal("createImageBitmap", async () => ({ width: 320, height: 240, close() {} }));
    const frames: ReturnType<typeof controller.snapshot>[] = [];
    controller.setAccessibilityInspection!(true);
    controller.subscribe((snapshot) => {
      if (snapshot.status === "streaming") frames.push(snapshot);
      if (snapshot.frameSequence === 2) controller.close();
    });
    controller.mount({
      width: 0,
      height: 0,
      getContext: () => ({ drawImage() {} }),
    } as unknown as HTMLCanvasElement);
    await vi.waitFor(() => expect(controller.snapshot().status).toBe("closed"));
    expect(frames[0]?.accessibility?.review.items[0]?.name).toBe("Chat with ChatGPT");
    expect(frames[1]?.accessibility).toBeUndefined();
    expect(invoke).toHaveBeenCalledWith("target.browser-device.inspect", {
      targetId: target.targetId,
      sessionId: "session-1",
      pageId: "page-1",
      expectedSequence: 2,
    });
    expect(invoke.mock.calls.some(([id]) => id === "target.snapshot.capture")).toBe(false);
  });
});
