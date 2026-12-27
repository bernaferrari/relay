const { app, BrowserWindow } = require("electron");

app
  .whenReady()
  .then(async () => {
    const window = new BrowserWindow({ width: 720, height: 460 });
    // The test substitutes its disposable browser for shell.openExternal.
    window.webContents.setWindowOpenHandler(({ url }) => {
      globalThis.handoff = url;
      return { action: "deny" };
    });
    await window.loadURL(process.env.TEST_DESKTOP_URL);
  })
  .catch(() => app.exit(1));
