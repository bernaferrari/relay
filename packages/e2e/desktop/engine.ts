// E2E SPI adapter for embedded Chromium views and PID-directed gestures.
// No debugging port, per-app selectors, or CUA runtime.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { defineEngine, EngineError, resolveExpression, type SemanticNode } from "e2e/engine";

type Budget = { signal: AbortSignal; timeoutMs: number };
type Row = Pick<SemanticNode, "role" | "testId" | "rect" | "name" | "value"> & {
  id: string;
  parent: number;
  disabled: boolean;
  hidden: boolean;
};
type Response = { stale?: boolean; error?: string; rows: Row[]; width: number; height: number };
type Node = SemanticNode & { children: Node[] };
type Point = { x: number; y: number };
type Size = { width: number; height: number };
export interface PointerFixtures {
  pointer: {
    click(point: Point & Size): Promise<void>;
    drag(gesture: Size & { path: readonly Point[] }): Promise<void>;
  };
}

function helper() {
  const child = spawn(
    "/usr/bin/swift",
    [fileURLToPath(new URL("./accessibility.swift", import.meta.url))],
    {
      env: Object.fromEntries(
        Object.entries(process.env).filter(([key]) =>
          /^(?:HOME|USER|LOGNAME|SHELL|PATH|TMPDIR|LANG|LC_.*|__CF_USER_TEXT_ENCODING)$/.test(key),
        ),
      ),
      stdio: ["pipe", "pipe", "inherit"],
    },
  );
  const closed = once(child, "close").catch(() => undefined);
  const input = child.stdin;
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  input.on("error", () => input.destroy());
  const close = async () => {
    input.end();
    const timer = setTimeout(() => child.kill(), 6000);
    try {
      await closed;
    } finally {
      clearTimeout(timer);
    }
  };
  let pending = false;
  async function request(payload: object, context: Budget) {
    if (pending || !input.writable) throw new Error("The desktop session is busy or closed.");
    context.signal.throwIfAborted();
    pending = true;
    const signal = AbortSignal.any([
      context.signal,
      AbortSignal.timeout(Math.max(1, Math.ceil(context.timeoutMs))),
    ]);
    let cancel: () => void;
    const aborted = new Promise<never>((_, reject) => {
      cancel = () => {
        input.end();
        reject(signal.reason);
      };
      signal.addEventListener("abort", cancel, { once: true });
    });
    try {
      input.write(JSON.stringify(payload) + "\n");
      const result = await Promise.race([lines.next(), aborted]);
      signal.throwIfAborted();
      if (result.done)
        throw new Error("The macOS helper stopped. Check Swift and Accessibility access.");
      const response: Response = JSON.parse(result.value);
      if (response.error) throw new Error(response.error);
      if (response.stale)
        throw new EngineError(
          "NODE_STALE",
          "Waiting for a unique window or an actionable control.",
          { retryable: true },
        );
      return response;
    } finally {
      signal.removeEventListener("abort", cancel!);
      pending = false;
    }
  }
  return { request, close };
}

export function embeddedDesktop(
  options: {
    physicalInput?: boolean;
    attach?: "read" | "interact";
    profileName?: string;
    native?: boolean;
  } = {},
) {
  if (
    options.profileName !== undefined &&
    (options.native || options.attach || !/^[a-zA-Z0-9_-]{1,36}$/.test(options.profileName))
  ) {
    throw new Error("Choose a dedicated test profile name without a path or attachment.");
  }
  let target: string;
  let session: ReturnType<typeof helper> | undefined;
  async function close() {
    const current = session;
    session = undefined;
    await current?.close();
  }
  async function start(context: Budget) {
    await close();
    session = helper();
    try {
      await session.request(
        {
          app: target,
          attach: !!options.attach,
          profileName: options.profileName,
          physicalInput: options.physicalInput,
          native: options.native,
        },
        context,
      );
    } catch (error) {
      await close();
      throw error;
    }
  }
  async function call(payload: object, context: Budget) {
    if (!session) throw new Error("Launch the test application with app.open().");
    return session.request(payload, context);
  }
  async function pointer(
    action: "point" | "drag",
    size: Size,
    path: readonly Point[],
    context: Budget,
  ) {
    const { width, height } = size;
    if (
      !options.physicalInput ||
      ![width, height].every((n) => Number.isInteger(n) && n > 0 && n <= 32767) ||
      (action === "point" ? path.length !== 1 : path.length < 2 || path.length > 64) ||
      !path.every(
        ({ x, y }) =>
          Number.isInteger(x) && x >= 0 && x < width && Number.isInteger(y) && y >= 0 && y < height,
      )
    )
      throw Error("Check the recorded points, window size and physical input setting.");
    const end = Date.now() + context.timeoutMs;
    const remaining = () => ({ signal: context.signal, timeoutMs: end - Date.now() });
    // The first window can take time to appear after app.open(). Retry only
    // observation. A partially delivered gesture must never run twice.
    for (;;) {
      try {
        await call({ action: "ready" }, remaining());
        break;
      } catch (error) {
        if (
          !(error instanceof EngineError) ||
          error.code !== "NODE_STALE" ||
          end - Date.now() < 100
        )
          throw error;
        await delay(80, undefined, { signal: context.signal });
      }
    }
    await call({ action, width, height, path, end }, remaining());
  }
  async function read(context: Budget, preview = false) {
    const { rows, width, height } = await call({ action: "read" }, context);
    const root: Node = { role: "window", ref: { id: "root", revision: "" }, children: [] };
    const nodes: Node[] = [];
    // Use the complete tree for locator resolution only. Keep unrelated window
    // text, input values and identifiers out of failure diagnostics.
    for (const { id, parent, role, disabled, hidden, name, testId, value, rect } of rows) {
      const node: Node = {
        role,
        ref: { id, revision: "" },
        states: { disabled, hidden },
        rect,
        children: [],
        ...(!preview && {
          name,
          testId: testId || undefined,
          value,
          text: role === "text" ? name : undefined,
        }),
      };
      (nodes[parent] ?? root).children.push(node);
      nodes.push(node);
    }
    return { root, viewport: { width, height } };
  }
  return defineEngine({
    name: "embedded-desktop",
    version: "1.0.0",
    spiVersion: 1,
    platform: "macos",
    workers: 1,
    async init({ app }) {
      if (process.platform !== "darwin") throw new Error("Embedded desktop replay requires macOS.");
      if (!app.appPath && !app.bundleId) throw new Error("Set appPath or bundleId.");
      target = app.appPath ?? app.bundleId!;
    },
    ...(options.attach
      ? { startAttempt: ({ signal }) => start({ signal, timeoutMs: 15000 }) }
      : { session: { restart: start } }),
    observe: (context) => read(context, true),
    async locate(expression, context) {
      return resolveExpression(expression, [(await read(context)).root]);
    },
    ...(options.attach !== "read" && {
      actions: ["tap", "fill", "swipe"] as const,
      async perform(ref, action, context) {
        if (action.kind !== "tap" && action.kind !== "fill" && action.kind !== "swipe")
          throw Error("Unsupported desktop action.");
        await call(
          {
            id: ref.id,
            action: action.kind,
            ...(action.kind === "fill"
              ? { value: action.value }
              : action.kind === "swipe"
                ? { direction: action.direction }
                : {}),
          },
          context,
        );
      },
      fixtures: {
        ...(options.physicalInput && {
          pointer: (ctx) =>
            ctx.fixture<PointerFixtures["pointer"]>(
              "pointer",
              {
                click: (point) => pointer("point", point, [point], ctx.operation()),
                drag: (gesture) => pointer("drag", gesture, gesture.path, ctx.operation()),
              },
              { click: { kind: "resource" }, drag: { kind: "resource" } },
            ),
        }),
        desktop: (ctx) =>
          ctx.fixture(
            "desktop",
            {
              keyboard: {
                async press(value: string) {
                  await call({ action: "press", value }, ctx.operation());
                },
                async type(value: string) {
                  await call({ action: "type", value }, ctx.operation());
                },
              },
            },
            { keyboard: { press: { kind: "resource" }, type: { kind: "resource" } } },
          ),
      },
      ...(options.physicalInput && {
        pointerActions: ["tap"] as const,
        async performAt(point, action, context) {
          if (action.kind !== "tap") throw Error("Only reviewed clicks are supported.");
          const { viewport } = await read(context, true);
          await pointer("point", viewport, [point], context);
        },
      }),
    }),
    endAttempt: close,
    dispose: close,
  });
}
