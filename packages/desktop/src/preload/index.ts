import { contextBridge, ipcRenderer } from "electron";
import type { ElectronAPI } from "./types";

const api: ElectronAPI = {
  storeGet: (name, key) => ipcRenderer.invoke("store-get", name, key),
  storeSet: (name, key, value) => ipcRenderer.invoke("store-set", name, key, value),
  storeDelete: (name, key) => ipcRenderer.invoke("store-delete", name, key),

  openExternal: (url) => {
    void ipcRenderer.invoke("open-external", url);
  },

  openLaneTab: (input) => ipcRenderer.invoke("lane-tab-open", input),
  setLaneCookie: (input) => ipcRenderer.invoke("lane-tab-set-cookie", input),
  getLaneCookies: (input) => ipcRenderer.invoke("lane-tab-cookies", input),

  desktopRecorder:
    process.platform === "darwin"
      ? {
          choosePath: (kind) => ipcRenderer.invoke("desktop-record:choose", kind),
          start: (app) => ipcRenderer.invoke("desktop-record:start", app),
          stop: () => ipcRenderer.invoke("desktop-record:stop"),
          subscribe(listener) {
            const handler = (
              _event: Electron.IpcRendererEvent,
              event: Parameters<typeof listener>[0],
            ) => listener(event);
            ipcRenderer.on("desktop-record:event", handler);
            return () => {
              ipcRenderer.removeListener("desktop-record:event", handler);
            };
          },
        }
      : undefined,
  openXcode: () => ipcRenderer.invoke("open-xcode"),

  notify: (title, body) => {
    void ipcRenderer.invoke("notify", title, body);
  },

  copyImage: (base64, mime) => ipcRenderer.invoke("clipboard-write-image", base64, mime),

  getServerUrl: () => ipcRenderer.invoke("get-server-url"),

  getWindowFocused: () => ipcRenderer.invoke("get-window-focused"),

  setBackgroundColor: (color) => ipcRenderer.invoke("set-background-color", color),

  updates: {
    getState: () => ipcRenderer.invoke("updates:get-state"),
    check: () => ipcRenderer.invoke("updates:check"),
    install: () => ipcRenderer.invoke("updates:install"),
    onState: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, state: Parameters<typeof listener>[0]) =>
        listener(state);
      ipcRenderer.on("updates:state", handler);
      return () => ipcRenderer.removeListener("updates:state", handler);
    },
  },
};

contextBridge.exposeInMainWorld("api", api);
