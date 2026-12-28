const { app, BrowserWindow } = require("electron");

app
  .whenReady()
  .then(async () => {
    const url = new URL(process.env.RELAY_LAB_DESKTOP_URL);
    if (url.protocol !== "http:" || url.hostname !== "127.0.0.1") return app.exit(1);
    const window = new BrowserWindow({
      show: false,
      acceptFirstMouse: true,
      width: 640,
      height: 480,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event) => event.preventDefault());
    window.once("ready-to-show", () => {
      window.show();
      window.focus();
    });
    await window.loadURL(url.href);
  })
  .catch(() => app.exit(1));
