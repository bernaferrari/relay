// E2E SPI adapter for embedded Chromium views and PID-directed gestures.
// No debugging port, per-app selectors, or CUA runtime.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { defineEngine, EngineError, resolveExpression, type SemanticNode } from "e2e/engine";
import { agentDesktop, type BackgroundTarget } from "./agent-desktop.js";
import { desktopCommand } from "./helper-lease.js";
import { beginTrace, type NativeTrace } from "./trace.js";

type Budget = { signal: AbortSignal; timeoutMs: number };
type Row = Pick<SemanticNode, "role" | "testId" | "rect" | "name" | "value"> & {
  id: string;
  role: string;
  parent: number;
  checked?: boolean;
  disabled: boolean;
  hidden: boolean;
};
type Response = {
  platform?: string;
  release?: string;
  build?: string;
  stale?: boolean;
  error?: string;
  rows: Row[];
  width: number;
  height: number;
  png?: string;
  target?: BackgroundTarget;
};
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
  const { program, args } = desktopCommand(
    fileURLToPath(new URL("./accessibility.swift", import.meta.url)),
    process.env.RELAY_E2E_SWIFT_LEASE,
  );
  const child = spawn(program, args, {
    env: Object.fromEntries(
      Object.entries(process.env).filter(([key]) =>
        /^(?:HOME|USER|LOGNAME|SHELL|PATH|TMPDIR|LANG|LC_.*|__CF_USER_TEXT_ENCODING)$/.test(key),
      ),
    ),
    stdio: ["pipe", "pipe", "inherit"],
  });
  const closed = once(child, "close").catch(() => undefined);
  const input = child.stdin;
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  input.on("error", () => input.destroy());
  const close = async (): Promise<NativeTrace | undefined> => {
    input.end();
    const timer = setTimeout(() => child.kill(), 6000);
    try {
      await closed;
      // EOF asks the helper to finish the movie before terminating the app.
      // An aborted request may still have a final response in the pipe.
      for await (const line of lines) {
        const { trace } = JSON.parse(line);
        if (trace) return trace;
      }
    } finally {
      clearTimeout(timer);
    }
  };
  let pending = false;
  async function request(payload: object, context: { signal: AbortSignal; timeoutMs?: number }) {
    if (pending || !input.writable) throw new Error("The desktop session is busy or closed.");
    context.signal.throwIfAborted();
    pending = true;
    const signal =
      context.timeoutMs === undefined
        ? context.signal
        : AbortSignal.any([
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
    /** Allow targeted fill to replace only exact synthetic fixtures. Empty-only by default. */
    replaceableValues?: readonly string[];
    attach?: "read" | "interact";
    profileName?: string;
    native?: boolean;
    /** Permit app.screenshot() to retain only the tested window as a PNG. */
    capture?: "window";
    /** Validate in AX and deliver only through agent-desktop's headless commands. */
    background?: true;
  } = {},
) {
  const recording = process.env.RELAY_E2E_TRACE === "1";
  if (recording && options.background)
    throw Error("Desktop traces require a foreground test window.");
  if (options.background && options.capture)
    throw Error(
      "Window images may be stale when covered. Run background checks without screenshots.",
    );
  if (options.background && (options.attach !== "interact" || options.physicalInput))
    throw new Error("Background control requires an attached app without physical input.");
  if (
    options.profileName !== undefined &&
    (options.native || options.attach || !/^[a-zA-Z0-9_-]{1,36}$/.test(options.profileName))
  ) {
    throw new Error("Choose a dedicated test profile name without a path or attachment.");
  }
  let target: string;
  let session: ReturnType<typeof helper> | undefined;
  let delivery: ReturnType<typeof agentDesktop> | undefined;
  let artifacts: string | undefined;
  let trace: Awaited<ReturnType<typeof beginTrace>> | undefined;
  let tracedAttempt = false;
  async function close() {
    const current = session;
    const pending = delivery;
    const evidence = trace;
    trace = undefined;
    delivery = undefined;
    session = undefined;
    const [result, stopped] = await Promise.allSettled([current?.close(), pending?.close()]);
    await evidence?.finish(result.status === "fulfilled" ? result.value : undefined);
    if (result.status === "rejected") throw result.reason;
    if (stopped.status === "rejected") throw stopped.reason;
  }
  async function start(context: Budget | { signal: AbortSignal }) {
    await close();
    // A restart must not overwrite evidence or bind an earlier recording to
    // the new process. Keep only the original launch for this attempt.
    if (artifacts && !tracedAttempt) {
      trace = await beginTrace(artifacts, recording);
      tracedAttempt = true;
    }
    session = helper();
    try {
      if (options.background) {
        const installed = import.meta.resolve("agent-desktop/package.json");
        delivery = agentDesktop(fileURLToPath(new URL("./bin/agent-desktop", installed)));
      }
      const ready = await session.request(
        {
          app: target,
          attach: !!options.attach,
          profileName: options.profileName,
          physicalInput: options.physicalInput,
          replaceableValues: options.replaceableValues,
          native: options.native,
          windowCapture: options.capture === "window",
          background: options.background,
          tracePath: trace?.moviePath,
        },
        context,
      );
      trace?.identify(ready);
    } catch (error) {
      await close();
      throw error;
    }
  }
  async function call(payload: object, context: Budget) {
    if (!session) throw new Error("Launch the test application with app.open().");
    return session.request(payload, context);
  }
  async function background(
    action: { kind: "tap" } | { kind: "fill" | "press"; value: string },
    context: Budget,
    id?: string,
  ) {
    const end = Date.now() + context.timeoutMs;
    const { target } = await call(
      { action: action.kind, id, ...(action.kind === "press" && { value: action.value }) },
      context,
    );
    if (!delivery || !target) throw Error("Could not validate background control.");
    await delivery.deliver(target, action, { signal: context.signal, timeoutMs: end - Date.now() });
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
    trace?.observe(rows);
    const root: Node = { role: "window", ref: { id: "root", revision: "" }, children: [] };
    const nodes: Node[] = [];
    // Use the complete tree for locator resolution only. Keep unrelated window
    // text, input values and identifiers out of failure diagnostics.
    for (const { id, parent, role, disabled, hidden, checked, name, testId, value, rect } of rows) {
      const node: Node = {
        role,
        ref: { id, revision: "" },
        states: { disabled, hidden, ...(checked !== undefined && { checked }) },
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
    async startAttempt({ signal, artifactsDir }) {
      artifacts = artifactsDir;
      tracedAttempt = false;
      // E2E already aborts this signal at launchTimeout, including Swift startup.
      if (options.attach) await start({ signal });
    },
    ...(!options.attach && { session: { restart: start } }),
    ...(options.capture === "window" && {
      artifacts: {
        async screenshot(_label, context) {
          if (!artifacts) throw Error("The screenshot has no active test attempt.");
          const directory = artifacts;
          const { png } = await call({ action: "windowCapture" }, context);
          context.signal.throwIfAborted();
          if (!png || directory !== artifacts)
            throw Error("No screenshot available for this test attempt.");
          // Never include arbitrary user labels in filenames. The runner records
          // the label and exact step ID in report.json alongside each artifact.
          const path = "window-" + randomUUID() + ".png";
          await writeFile(join(directory, path), Buffer.from(png, "base64"), {
            mode: 0o600,
            flag: "wx",
            signal: context.signal,
          });
          return path;
        },
      },
    }),
    observe: (context) => read(context, true),
    async locate(expression, context) {
      return resolveExpression(expression, [(await read(context)).root]);
    },
    ...(options.attach !== "read" && {
      actions: options.background
        ? (["tap", "fill"] as const)
        : (["tap", "fill", "swipe", "hover"] as const),
      async perform(ref, action, context) {
        if (options.background) {
          if (action.kind === "tap") return background({ kind: "tap" }, context, ref.id);
          if (action.kind === "fill")
            return background({ kind: "fill", value: action.value }, context, ref.id);
          throw Error("This action is unavailable in background mode.");
        }
        if (
          action.kind !== "tap" &&
          action.kind !== "fill" &&
          action.kind !== "hover" &&
          action.kind !== "swipe"
        )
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
                  if (options.background)
                    return background({ kind: "press", value }, ctx.operation());
                  await call({ action: "press", value }, ctx.operation());
                },
                async type(value: string) {
                  if (options.background) throw Error("Use a targeted fill in background mode.");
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
    async endAttempt() {
      artifacts = undefined;
      await close();
    },
    dispose: close,
  });
}
