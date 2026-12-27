import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, lstat, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { approveDesktopSignIn, sendDesktopSignInLink } from "../desktop/browser.js";
import { startIdentityService } from "../examples/desktop-sign-in/identity.js";

const origin = "https://qa.example.test";
const approval = {
  origin,
  approveButton: "Continue as Relay QA",
  confirmationText: "Desktop connected",
  timeoutMs: 10_000,
};
const example = { origin, name: "qa", value: "private-cookie" };

async function worker(t: TestContext, account = example) {
  const directory = await mkdtemp(join(tmpdir(), "relay-auth-"));
  const previous = process.env.RELAY_BROWSER_HOME;
  process.env.RELAY_BROWSER_HOME = directory;
  t.after(async () => {
    if (previous === undefined) delete process.env.RELAY_BROWSER_HOME;
    else process.env.RELAY_BROWSER_HOME = previous;
    await rm(directory, { force: true, recursive: true });
  });
  const session = join(directory, "session.json");
  await writeFile(session, JSON.stringify(account), { mode: 0o600 });
  const socket = join(directory, "approval.sock");
  return {
    directory,
    session,
    socket,
    async wait() {
      for (let i = 0; i < 100; i++) {
        if ((await lstat(socket).catch(() => undefined))?.isSocket()) return;
        await delay(20);
      }
      throw Error("The sign-in step did not start listening.");
    },
  };
}

async function supply(link: string) {
  const child = spawn(process.execPath, [
    "--import",
    "tsx",
    fileURLToPath(new URL("./browser-link.ts", import.meta.url)),
    "--stdin",
  ]);
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.on("data", (chunk) => {
    output += chunk;
  });
  child.stdin.end(link + "\n");
  const [code] = await once(child, "close");
  assert.ok(!output.includes(link) && !output.includes("private-cookie"), "A secret was printed.");
  return code;
}

test("the private bridge approves one fresh link and the original desktop session receives the reply", async (t) => {
  const identity = await startIdentityService();
  t.after(() => identity.close());
  const bridge = await worker(t, identity.session());
  const desktop = await chromium.launch();
  t.after(() => desktop.close());
  const page = await desktop.newPage();
  await page.addInitScript(() => {
    window.open = (url) => {
      Reflect.set(window, "pending", url);
      return null;
    };
  });
  await page.goto(identity.desktopUrl);
  const signedOut = () => fetch(identity.origin + "/messages", { method: "POST", body: "hello" });
  assert.equal((await signedOut()).status, 401);
  await page.getByRole("button", { name: "Sign in" }).click();
  const handoff: string = await page.evaluate(() => Reflect.get(window, "pending"));
  const link = new URL(handoff, identity.origin).href;
  await Promise.all([
    approveDesktopSignIn({ ...approval, origin: identity.origin }),
    bridge.wait().then(async () => assert.equal(await supply(link), 0)),
  ]);
  await page.getByRole("heading", { name: "Welcome, Relay QA", exact: true }).waitFor();
  assert.equal((await signedOut()).status, 401);
  await page.getByRole("textbox", { name: "Message" }).fill("hello");
  await page.getByRole("button", { name: "Send" }).click();
  await page
    .getByRole("region", { name: "Local reply" })
    .getByText("Received hello", { exact: true })
    .waitFor();
  assert.equal(await supply(link), 1);
  await assert.rejects(lstat(bridge.socket), { code: "ENOENT" });
});

test("the sign-in worker rejects shared, mismatched, linked and malformed sessions before opening a socket", async (t) => {
  const { directory, session, socket } = await worker(t);
  const denied = async () => {
    await assert.rejects(approveDesktopSignIn(approval), (error: Error) => {
      assert.equal(Reflect.get(error, "code"), "AUTH_CREDENTIAL_UNAVAILABLE");
      assert.doesNotMatch(String(error.stack), /private-cookie/);
      return true;
    });
    await assert.rejects(lstat(socket), { code: "ENOENT" });
  };
  await chmod(directory, 0o750);
  await denied();
  await chmod(directory, 0o700);
  await chmod(session, 0o644);
  await denied();
  await chmod(session, 0o600);
  await writeFile(session, JSON.stringify({ ...example, origin: origin + ":444" }));
  await denied();
  await writeFile(session, "{ private-cookie");
  await denied();
  await rm(session);
  const target = join(directory, "private-cookie");
  await writeFile(target, JSON.stringify(example), { mode: 0o600 });
  await symlink(target, session);
  await denied();
});

test("a second worker cannot replace a listener and a mismatched sender cannot proceed", async (t) => {
  const bridge = await worker(t);
  await Promise.all([
    assert.rejects(approveDesktopSignIn(approval), (error: Error) => {
      assert.match(error.message, /interrupted/);
      assert.doesNotMatch(error.stack ?? "", /private-code/);
      return true;
    }),
    bridge.wait().then(async () => {
      await assert.rejects(approveDesktopSignIn(approval), /busy or unavailable/);
      await assert.rejects(sendDesktopSignInLink(origin + ":4433/private-code"), /No matching/);
    }),
  ]);
  await assert.rejects(lstat(bridge.socket), { code: "ENOENT" });
});

test("a missed handoff expires and leaves no link for the next run", async (t) => {
  const { socket } = await worker(t);
  await assert.rejects(approveDesktopSignIn({ ...approval, timeoutMs: 50 }), /expired/);
  await assert.rejects(lstat(socket), { code: "ENOENT" });
  await assert.rejects(sendDesktopSignInLink(origin + "/private-code"), /No matching/);
  for (const url of [
    "https://user:secret@qa.example.test/approve",
    "http://qa.example.test",
    "file:///foo",
    origin + "\nmalformed",
  ]) {
    await assert.rejects(sendDesktopSignInLink(url), /single HTTPS/);
  }
});
