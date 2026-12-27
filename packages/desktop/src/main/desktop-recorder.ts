import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { app, dialog, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import { desktopEventSchema, macAppSchema, type DesktopEvent } from "@relay/protocol";

// This capability is local to the Relay window. The HTTP server, remote clients,
// project code and embedded frames cannot start or subscribe to a recording.
export function registerDesktopRecorder(win: BrowserWindow, rendererPath: string) {
  const contents = win.webContents;
  let child: ChildProcess | undefined;
  let startup: NodeJS.Timeout | undefined;
  const send = (event: DesktopEvent) => {
    if (!contents.isDestroyed()) contents.send("desktop-record:event", event);
  };
  function end(message?: string, notify = true) {
    if (!child) return;
    clearTimeout(startup);
    child.kill();
    child = undefined;
    if (notify) {
      send(message ? { kind: "error", message } : { kind: "stopped" });
      if (!win.isDestroyed() && win.isVisible()) win.focus();
    }
  }
  const cleanup = () => end(undefined, false);
  win.once("closed", () => {
    cleanup();
    app.off("before-quit", cleanup);
  });
  app.on("before-quit", cleanup);
  contents.on("render-process-gone", cleanup);
  contents.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument) cleanup();
  });
  contents.ipc.handle("desktop-record:stop", () => end());
  function requireActiveRelay(event: IpcMainInvokeEvent) {
    const frame = event.senderFrame;
    const dev = process.env.ELECTRON_RENDERER_URL;
    if (
      !frame ||
      frame !== contents.mainFrame ||
      !win.isFocused() ||
      !(dev
        ? new URL(frame.url).origin === new URL(dev).origin
        : frame.url.startsWith("file:") && fileURLToPath(frame.url) === rendererPath)
    )
      throw new Error("Start recording from the active Relay window.");
    if (child) throw new Error("A desktop recording is already active.");
  }
  contents.ipc.handle("desktop-record:choose", async (event, kind: unknown) => {
    requireActiveRelay(event);
    if (kind !== "app" && kind !== "project" && kind !== "parent")
      throw new Error("Unknown path type.");
    const result = await dialog.showOpenDialog(
      win,
      kind === "app"
        ? {
            title: "Choose a Mac app",
            defaultPath: "/Applications",
            properties: ["openFile"],
            filters: [{ name: "Applications", extensions: ["app"] }],
          }
        : {
            title:
              kind === "project"
                ? "Open a trusted E2E project"
                : "Choose where to create your project",
            properties: ["openDirectory", "createDirectory"],
          },
    );
    return result.canceled ? undefined : result.filePaths[0];
  });
  contents.ipc.handle("desktop-record:start", (event, value: unknown) => {
    requireActiveRelay(event);
    const target = macAppSchema.parse(value);
    // The development Relay.app is also "packaged" to Electron. Its entry
    // imports the workspace build, while signed apps keep the helper outside ASAR.
    const build = fileURLToPath(new URL("../", import.meta.url));
    const root =
      app.isPackaged && build.startsWith(process.resourcesPath + "/")
        ? process.resourcesPath
        : build;
    const current = spawn(join(root, "recorder/relay-desktop-recorder"), [target], {
      stdio: ["ignore", "pipe", "ignore"],
      env: { HOME: process.env.HOME, USER: process.env.USER, PATH: "/usr/bin:/bin" },
    });
    child = current;
    startup = setTimeout(() => end("The app did not open within 30 seconds."), 30000);
    const problem = () => {
      if (child === current)
        end("The desktop recorder stopped unexpectedly. Check macOS permissions and try again.");
    };
    current.once("error", problem);
    current.once("close", problem);
    const lines = createInterface({ input: current.stdout });
    lines.on("line", (line) => {
      if (child !== current) return;
      try {
        const data = desktopEventSchema.parse(JSON.parse(line));
        if (data.kind === "error") return end(data.message);
        if (data.kind === "stopped") return end();
        clearTimeout(startup);
        send(data);
      } catch {
        problem();
      }
    });
  });
}
