import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

type Rect = { x: number; y: number; width: number; height: number };
export type BackgroundTarget = Rect & {
  pid: number;
  windowId: number;
  control?: Rect & { role: string; name: string };
};
type Action = { kind: "tap" } | { kind: "fill" | "press"; value: string };
type Budget = { signal: AbortSignal; timeoutMs: number };

const unavailable =
  "Could not start agent-desktop. Check the installed macOS binary and its permissions.";
const uncertain =
  "Background delivery was not confirmed. Check the app before running the step again.";
const moved =
  "The background window changed or is no longer visible. Keep the test window open and still.";
const unsafeField =
  "Could not confirm one empty, editable background field. Check the app before continuing.";
const stale = "Could not confirm one matching background control. Check the current window.";

const roles: Record<string, readonly string[]> = {
  button: ["button", "popupbutton", "menubutton", "combobox"],
  textbox: ["textfield"],
  combobox: ["combobox"],
  text: ["text", "statictext", "label"],
  group: ["group"],
  menuitem: ["menuitem"],
  menu: ["menu"],
  link: ["link"],
  heading: ["heading"],
  checkbox: ["checkbox"],
  radio: ["radio", "radiobutton"],
  tablist: ["tablist", "tabgroup"],
  image: ["image"],
};

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function matches(bounds: unknown, rect: Rect) {
  return (
    object(bounds) &&
    bounds.x === rect.x &&
    bounds.y === rect.y &&
    bounds.width === rect.width &&
    bounds.height === rect.height
  );
}

function validRect(rect: Rect) {
  return (
    [rect.x, rect.y, rect.width, rect.height].every(
      (value) => Number.isFinite(value) && Math.abs(value) <= 2147483647,
    ) &&
    rect.width > 0 &&
    rect.height > 0
  );
}

function assertWindow(rows: unknown, target: BackgroundTarget, id: string) {
  if (!Array.isArray(rows)) throw Error(moved);
  const windows = rows.filter(object);
  const found = windows.filter((item) => item.id === id);
  const window = found[0];
  if (
    found.length !== 1 ||
    window.pid !== target.pid ||
    window.visible !== true ||
    (window.minimized !== undefined && window.minimized !== false) ||
    !matches(window.bounds, target)
  )
    throw Error(moved);
  if (
    window.is_focused !== false ||
    windows.some((item) => item.pid === target.pid && item.is_focused)
  )
    throw Error(
      "The test app is in front. Switch to another app before running in the background.",
    );
}

function controlRef(data: unknown, target: BackgroundTarget, id: string, fill: boolean) {
  const field = target.control;
  const invalid = fill ? unsafeField : stale;
  if (
    !field ||
    !object(data) ||
    !object(data.window) ||
    data.window.id !== id ||
    (data.window.pid != null && data.window.pid !== target.pid) ||
    data.complete !== true ||
    typeof data.snapshot_id !== "string" ||
    !/^s[a-z0-9]+$/.test(data.snapshot_id) ||
    !object(data.tree) ||
    !matches(data.tree.bounds, target)
  )
    throw Error(invalid);
  const pending: unknown[] = [data.tree];
  let match: Record<string, unknown> | undefined;
  while (pending.length) {
    const node = pending.pop();
    if (!object(node)) throw Error(invalid);
    if (node.children != null) {
      if (!Array.isArray(node.children)) throw Error(invalid);
      for (const child of node.children) pending.push(child);
    }
    if (
      typeof node.role !== "string" ||
      !Object.hasOwn(roles, field.role) ||
      !roles[field.role].includes(node.role) ||
      (node.name ?? "") !== field.name ||
      !matches(node.bounds, field)
    )
      continue;
    if (
      match ||
      (node.enabled != null && node.enabled !== true) ||
      (node.states != null &&
        (!Array.isArray(node.states) ||
          node.states.some(
            (state) =>
              typeof state !== "string" ||
              ["disabled", "hidden", "readonly", "read_only", "protected", "offscreen"].includes(
                state,
              ),
          )))
    )
      throw Error(invalid);
    match = node;
  }
  if (!match) throw Error(invalid);
  const actions = match.available_actions ?? [];
  if (!Array.isArray(actions)) throw Error(invalid);
  // Swift separately confirms the AX field is empty. Empty values can be
  // omitted from the CLI snapshot, but any conflicting value blocks the write.
  if (fill && ((match.value ?? "") !== "" || !actions.includes("SetValue"))) throw Error(invalid);
  if (!fill && (!actions.includes("Click") || match.ref_id == null)) return undefined;
  if (
    typeof match.ref_id !== "string" ||
    !match.ref_id.startsWith("@" + data.snapshot_id + ":") ||
    !/^@s[a-z0-9]+:e[0-9]+$/.test(match.ref_id)
  )
    throw Error(invalid);
  return match.ref_id;
}

function response(command: string, code: number | null, stdout: string) {
  let result: unknown;
  try {
    result = JSON.parse(stdout);
  } catch {
    throw Error(uncertain);
  }
  if (!object(result) || result.version !== "2.7" || result.command !== command)
    throw Error(uncertain);
  if (code !== 0 || result.ok !== true) {
    if (object(result.error) && result.error.code === "POLICY_DENIED")
      throw Error(
        "agent-desktop blocked this action in headless mode. Use a supported background action.",
      );
    throw Error(uncertain);
  }
  return result.data;
}

// Never forward stderr, a command line or an untrusted adapter error. Even
// inventory and snapshot output can contain unrelated window titles and text.
async function invoke(
  binary: string,
  home: string,
  signal: AbortSignal,
  args: string[],
  value?: string,
) {
  if (signal.aborted) throw Error(uncertain);
  const child = spawn(binary, args, {
    stdio: ["pipe", "pipe", "ignore"],
    env: {
      PATH: process.env.PATH,
      HOME: home,
      TMPDIR: home,
      LANG: process.env.LANG,
      AGENT_DESKTOP_HOME: home,
    },
  });
  const stop = () => {
    child.kill("SIGKILL");
  };
  signal.addEventListener("abort", stop, { once: true });
  try {
    const chunks: Buffer[] = [];
    let length = 0;
    const limit = args[0] === "snapshot" ? 32 * 1024 * 1024 : 4 * 1024 * 1024;
    const closed = new Promise<number | null>((resolve, reject) => {
      child.once("error", () => reject(Error(unavailable)));
      child.once("close", resolve);
      child.stdout.on("data", (chunk: Buffer) => {
        length += chunk.byteLength;
        if (length > limit) stop();
        else chunks.push(chunk);
      });
      child.stdout.on("error", stop);
      child.stdin.on("error", () => child.stdin.destroy());
    });
    child.stdin.end(value);
    const code = await closed;
    if (signal.aborted || length > limit) throw Error(uncertain);
    return response(args[0], code, Buffer.concat(chunks).toString("utf8"));
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

function checkStatus(data: unknown, home: string) {
  if (
    !object(data) ||
    data.platform !== "macos" ||
    data.version !== "1.4.1" ||
    data.state_root !== home ||
    !object(data.state_root_privacy) ||
    data.state_root_privacy.ok !== true ||
    data.tracing !== false
  )
    throw Error(
      "Use agent-desktop 1.4.1 on macOS with a private state folder and tracing disabled.",
    );
  if (!object(data.session) || data.session.state !== "unlocked")
    throw Error("Unlock the Mac to run background desktop tests.");
  if (
    !object(data.permissions) ||
    !object(data.permissions.accessibility) ||
    data.permissions.accessibility.state !== "granted"
  )
    throw Error("Allow Accessibility access for agent-desktop in System Settings.");
}

function validate(target: BackgroundTarget, action: Action) {
  if (
    !Number.isSafeInteger(target.pid) ||
    target.pid <= 0 ||
    !Number.isSafeInteger(target.windowId) ||
    target.windowId <= 0 ||
    !validRect(target)
  )
    throw Error(moved);
  if (action.kind === "press") {
    if (action.value !== "Escape") throw Error("Only Escape is supported in the background.");
    return;
  }
  const field = target.control;
  if (
    !field ||
    !validRect(field) ||
    field.x < target.x ||
    field.y < target.y ||
    field.x + field.width > target.x + target.width ||
    field.y + field.height > target.y + target.height
  )
    throw Error("The target control must be inside the background window.");
  if (action.kind === "fill") {
    if (field.role !== "textbox" || !action.value || Buffer.byteLength(action.value) > 131072)
      throw Error(unsafeField);
  } else if (action.kind !== "tap") throw Error("Unsupported background action.");
}

export function agentDesktop(binary: string) {
  if ((!isAbsolute(binary) && binary !== "agent-desktop") || binary.includes("\0"))
    throw Error(unavailable);
  const closing = new AbortController();
  let active: Promise<void> | undefined;

  async function perform(target: BackgroundTarget, action: Action, budget: Budget) {
    validate(target, action);
    if (!Number.isFinite(budget.timeoutMs) || budget.timeoutMs <= 0 || budget.signal.aborted)
      throw Error("Background action cancelled before delivery.");
    const ms = Math.min(2147483647, Math.ceil(budget.timeoutMs));
    const deadline = performance.now() + ms;
    const signal = AbortSignal.any([budget.signal, closing.signal, AbortSignal.timeout(ms)]);
    // mkdtemp creates a private 0700 directory. The CLI stores scoped snapshot
    // refs here only for the lifetime of this one attempt.
    const home = await mkdtemp(join(tmpdir(), "relay-agent-desktop-")).catch(() => {
      throw Error("Could not create private storage for background testing.");
    });
    try {
      const run = (args: string[], value?: string) => {
        if (performance.now() >= deadline) throw Error(uncertain);
        return invoke(binary, home, signal, args, value);
      };
      const remaining = () => String(Math.max(1, Math.floor(deadline - performance.now())));
      const id = "w-" + target.windowId;
      const checkWindow = async () =>
        assertWindow(await run(["list-windows", "--timeout-ms", remaining()]), target, id);
      checkStatus(await run(["status"]), home);
      await checkWindow();
      let delivered: unknown;
      if (action.kind === "press") {
        delivered = await run(["press", "escape", "--window-id", id]);
      } else {
        const snapshot = await run([
          "snapshot",
          "--window-id",
          id,
          "--include-bounds",
          "--max-depth",
          "55",
          "--timeout-ms",
          remaining(),
        ]);
        const ref = controlRef(snapshot, target, id, action.kind === "fill");
        await checkWindow();
        if (action.kind === "fill") {
          if (!ref) throw Error(unsafeField);
          delivered = await run(
            ["set-value", ref, "--stdin", "--timeout-ms", remaining()],
            action.value,
          );
        } else if (ref) {
          delivered = await run(["click", ref, "--timeout-ms", remaining()]);
        } else {
          // The Swift caller hit-tested this control center. Use it only when
          // no semantic click exists, never as a retry after a delivery.
          const field = target.control!;
          const x = Math.floor(field.x + field.width / 2 - target.x);
          const y = Math.floor(field.y + field.height / 2 - target.y);
          delivered = await run(["mouse-click", "--window-id", id, "--window-xy", x + "," + y]);
        }
      }
      if (
        !object(delivered) ||
        !object(delivered.disposition) ||
        (delivered.disposition.delivery !== "delivered_unverified" &&
          delivered.disposition.delivery !== "delivered_verified")
      )
        throw Error(uncertain);
    } finally {
      await rm(home, { recursive: true, force: true }).catch(() => {
        throw Error("Could not remove private background test data. Check temporary storage.");
      });
    }
  }

  return {
    async deliver(target: BackgroundTarget, action: Action, context: Budget) {
      if (active || closing.signal.aborted)
        throw Error("The background session is busy or closed.");
      active = perform(target, action, context);
      try {
        await active;
      } finally {
        active = undefined;
      }
    },
    async close() {
      closing.abort();
      await active?.catch(() => undefined);
    },
  };
}
