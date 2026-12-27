# Browser approval during desktop replay

A recorded Mac test can open an approval link in a fresh headless browser and continue in the original desktop process. The app must support a first-party approval page, a dedicated test account cookie, and a way to get the pending link. The desktop app must pick up its own session after approval. Relay leaves system browser settings alone.

Use a local test account with limited access. A click can grant access to the desktop requesting it. Only supply a link that came from this particular test on this worker. Never approve a link from chat, email, a different desktop session or an unknown source.

## Try it without an account

From the Relay checkout, install the matching browser once on each Mac. On a disconnected network, provision the matching Playwright browser cache when you prepare the machine.

```sh
pnpm --filter @relay/e2e exec playwright-core install chromium --only-shell
pnpm test:e2e:handoff
node --import tsx --test packages/e2e/scripts/browser-desktop.test.ts
```

The first suite exercises the private link channel, the browser, the local identity service and failure cases. The desktop test needs an unlocked Mac with Accessibility permission and Swift. It creates a temporary desktop app and a generated project, clicks **Sign in**, delivers a fresh pending link, verifies the signed-in account, then sends a local greeting and checks the reply. The test removes the fixture and session afterward.

## Prepare a test user

Each worker runs under its own login. In that login create a private local directory outside the project, build and shared results.

```sh
install -d -m 700 "$HOME/.relay/browser-sign-in"
```

Have your test credential issuer write a short-lived session to `~/.relay/browser-sign-in/session.json`. The file must be a regular file owned by this user, mode `0600`, with no additional hard links. Its JSON contains the exact issuing origin, cookie name and cookie value. An example with a placeholder follows.

```json
{
  "origin": "https://auth.qa.example.com",
  "name": "qa",
  "value": "REPLACE_WITH_AN_ISSUED_TEST_COOKIE"
}
```

Keep the file local and rotate or revoke it through the issuer. Keep passwords, cookies and one-time URLs out of source, arguments, environment variables and reports. The optional `RELAY_BROWSER_HOME` variable sets a different absolute directory for both receiver and sender. Choose a short path because macOS limits Unix socket names. Use a dedicated account and directory for each worker.

## Record and replay

1. Record the desktop sign-in click. During review add a browser approval step after that click. Pin the exact HTTPS origin, including a nonstandard port if needed, with no path or trailing slash. Plain HTTP works only on `127.0.0.1` for local fixtures. Specify the full approval button name, including the intended test account, and the exact confirmation text.
2. Immediately after approval, check a visible desktop control that identifies the signed-in account and workspace. Confirm the intended destination before any write.
3. Start the test. When the desktop requests approval and the test is waiting, run `pnpm e2e:handoff` in the same login. Wait for the hidden prompt, paste the pending approval URL and press Return. Use a dedicated test desktop where copying a temporary link is acceptable. Avoid synced clipboards or history tools.
4. Wait for the browser confirmation and desktop assertion in Relay. The terminal acknowledges delivery of the link only. A successful approval can persist even if the desktop check fails. Inspect the account before running again.

For unattended tests, let a trusted local app hook or harness deliver the pending link to `pnpm e2e:handoff --stdin` through a pipe after the test begins listening. Supply one URL and close the pipe. A TypeScript harness can call `sendDesktopSignInLink(link)` from the generated project's `driver/browser.ts` directly. The [generated desktop integration test](../../scripts/browser-desktop.test.ts) demonstrates the hook and the transport. No clipboard polling, browser history access or public web server is needed.

## Limits and recovery

- The receiver listens for one link for 60 seconds by default. Only a sender with the same exact origin can deliver a link. A mismatch, another active listener, an expired wait or missing credentials blocks the attempt. The test never queues a link for a later run.
- The confirmation page must stay on one origin. Redirects, cross-origin requests, WebSockets and service workers are blocked. A provider that requires MFA, another origin or a custom URL scheme still needs its regular interactive sign-in. In that case use a desktop check with a longer timeout and complete sign-in manually.
- On a hard kill, check for a live worker and an already approved session before removing a stale `approval.sock` from the private directory. Do not replace another worker's listener. A new attempt needs its own fresh link.
