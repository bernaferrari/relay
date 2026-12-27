import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createMacTestProject } from "../../server/src/e2e/create-mac-test.ts";
import { sendDesktopSignInLink } from "../desktop/browser.js";
import { startIdentityService } from "../examples/desktop-sign-in/identity.js";

// The packaged fixture has no debug port. Its own sign-in hook substitutes
// a private pipe for shell.openExternal, leaving the personal browser alone.
test(
  "a generated desktop project approves a fresh browser request, returns and verifies a new reply",
  { skip: process.platform !== "darwin", timeout: 95_000 },
  async (t) => {
    const dir = await mkdtemp("/private/tmp/relay-browser-");
    const authorization = await startIdentityService();
    const previous = process.env.RELAY_BROWSER_HOME;
    process.env.RELAY_BROWSER_HOME = dir;
    const server = createServer();
    t.after(async () => {
      authorization.close();
      server.close();
      if (previous === undefined) delete process.env.RELAY_BROWSER_HOME;
      else process.env.RELAY_BROWSER_HOME = previous;
      await rm(dir, { recursive: true, force: true });
    });
    const socket = join(dir, "fixture.sock");
    server.listen(socket);
    await once(server, "listening");
    const app = join(dir, "Fixture.app");
    const project = join(dir, "project");
    const bin = join(app, "Contents/MacOS");
    await mkdir(bin, { recursive: true });
    await writeFile(
      join(app, "Contents/Info.plist"),
      `<plist version="1.0"><dict>
      <key>CFBundleIdentifier</key><string>dev.relay.signin</string>
      <key>CFBundleExecutable</key><string>Fixture</string>
      <key>CFBundlePackageType</key><string>APPL</string>
    </dict></plist>`,
    );
    const electron = createRequire(new URL("../../desktop/package.json", import.meta.url))(
      "electron",
    );
    const entry = join(dir, "main.cjs");
    const main = fileURLToPath(new URL("../examples/desktop-sign-in/main.cjs", import.meta.url));
    const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
    await writeFile(
      join(bin, "Fixture"),
      `#!/bin/sh
exec ${quote(electron)} ${quote(entry)} "$@"
`,
      { mode: 0o700 },
    );
    await writeFile(
      entry,
      `
      const transport = require("node:net").connect(${JSON.stringify(socket)});
      Object.defineProperty(globalThis, "handoff", { set(url) { transport.end(url); } });
      transport.once("data", (href) => {
        process.env.TEST_DESKTOP_URL = href.toString();
        require(${JSON.stringify(main)});
      });
    `,
    );
    await writeFile(join(dir, "session.json"), JSON.stringify(authorization.session()), {
      mode: 0o600,
    });
    await createMacTestProject(project, {
      app,
      isolatedProfile: true,
      title: "Sign in and receive a reply",
      role: "text",
      label: "Received hello",
      scope: "Local reply",
      steps: [
        { kind: "click", target: { by: "button", label: "Sign in" } },
        {
          kind: "browser",
          origin: authorization.origin,
          approveButton: "Continue as Relay QA",
          confirmationText: "Desktop connected",
          timeoutMs: 15_000,
        },
        { kind: "check", role: "text", label: "Welcome, Relay QA" },
        { kind: "click", target: { by: "textbox", label: "Message" } },
        { kind: "input", text: "hello" },
        { kind: "click", target: { by: "button", label: "Send" } },
        { kind: "check", role: "text", label: "hello", scope: "You" },
      ],
    });
    const unauthenticated = () =>
      fetch(authorization.origin + "/messages", { method: "POST", body: "hello" });
    assert.equal((await unauthenticated()).status, 401);
    let handoff = "";
    const deliver = async () => {
      const [connection] = await once(server, "connection");
      connection.write(authorization.desktopUrl);
      for await (const part of connection) handoff += part.toString();
      for (let i = 0; i < 100 && !existsSync(join(dir, "approval.sock")); i++) await delay(50);
      await sendDesktopSignInLink(handoff);
    };
    const run = promisify(execFile)(join(project, "node_modules/.bin/e2e"), ["run"], {
      cwd: project,
      env: { ...process.env, E2E_TELEMETRY_DISABLED: "1" },
      timeout: 80_000,
    });
    await Promise.all([
      run.catch((error) => {
        const safe = String(error.stdout + " " + error.stderr)
          .replaceAll(authorization.session().value, "[redacted]")
          .replaceAll(/https?:\/\/\S+/g, "[redacted]");
        throw Error(safe);
      }),
      deliver(),
    ]);
    const report = await readFile(join(project, ".relay/upstream/report.json"), "utf8");
    assert.equal(JSON.parse(report).run.status, "passed");
    assert.equal((await unauthenticated()).status, 401);
    assert.ok(handoff.length > 0);
    for (const file of ["tests/launch.e2e.ts", "reviewed.json", ".relay/upstream/report.json"]) {
      const content = await readFile(join(project, file), "utf8");
      for (const secret of [handoff, authorization.session().value, authorization.desktopUrl]) {
        assert.ok(!content.includes(secret), "The desktop authorization must stay private.");
      }
    }
  },
);
