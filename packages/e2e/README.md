# Relay support for upstream e2e

Opt-in, pinned integration for `e2e@0.26.1`. Relay's existing visual/YAML execution remains available. This package runs the real upstream program; it never translates TypeScript into Relay instructions.

## Coordinate your own workers

[Host Fleet on the web](HOST-WEB.md) to see live results, manage workers and rerun a reviewed plan. Start on one Mac or set up team sign-in behind HTTPS.

[Run a self-hosted fleet](HOST.md) with one local coordinator, a persistent queue and independent worker checkouts. Try `pnpm e2e:host:rehearse --out ./coordinator-demo` before setting up any machines. Open [Devices → Fleet](HOST.md#manage-the-fleet-in-relay) to plan capacity, review worker assignments and investigate failures. Use the [private Google Cloud example](HOST-GOOGLE-CLOUD.md) for Compute Engine and Cloud SQL. See [storage and recovery](HOST-STORAGE.md) for PostgreSQL, multiple coordinators and backups.

## Verify sign-in with a dedicated test phone

Run `pnpm test:e2e:qa-lab` from the repository root to exercise an Electron login with simulated delivery. The [desktop example](examples/desktop-lab/README.md) tests both success and rejection. Use `verifyLabSms` from `@relay/e2e/qa-lab` for a single synthetic staging challenge or `withLabPhones` to reserve several aliases together. [Configure the broker, workers, staging backend and Android receiver](../qa-lab/README.md) for physical delivery.

## Add a reporter to a trusted project

Build this workspace package (`pnpm --filter @relay/e2e build`) and make it available to the project alongside `e2e@0.26.1`:

```ts
import { relayReporter } from "@relay/e2e";

export default {
  // Keep the project's original targets, engines, fixtures, models and settings.
  ...existingConfig,
  reporters: [
    ...(existingConfig.reporters ?? ["list"]),
    relayReporter({ directory: "/absolute/path/to/relay-evidence", requireHumanReview: true }),
  ],
};
```

The reporter has no constructor filesystem effects. Workers can safely instantiate it while loading configuration. Live events enter a bounded local queue; duplicate sequence deliveries are ignored. `event-stream.json` records dropped events and write failures, while the final report reconciles results, attempts and steps. No network uploads happen in `onEvent`.

Each durable run directory contains the untouched `report.json`, a separate `receipt.json`, `events.jsonl`, and content-addressed artifact copies. Result, target, agent, repeat, attempt, step, configuration and runner identities remain in the upstream document. Serial-group and carried artifacts are retained with their own attribution. Source trace-page paths are retained as provenance; trace pages are not yet independently copied.

Import is idempotent for an identical report. A different report under the same upstream run identity is rejected. Local paths and symlink destinations must stay inside the declared artifacts directory. Hash/size mismatches, missing files, external URLs and incomplete redaction remain explicit unavailable evidence. The prototype does not bypass upstream secret/screenshot policy or download remote evidence.

## Open a project in Relay

Build this package, start Relay, and choose **Tests → Import code tests**. The project must install e2e 0.26.1 with the engines its targets use. Explicitly trust its executable configuration before collection. Relay generates a temporary reporter wrapper without rewriting Test source or config. Results use the existing Run gallery, review decisions, and exports. The original upstream report is included in the evidence export.

A `relay.evidence.json` file can declare `obligations`, `requiredArtifactKinds`, and `maxArtifactBytes`. The project workflow always requires human review. Required capture declarations are frozen per execution. Optional diagnostics do not block screenshot-only acceptance. Retry evidence import uses retained reports and artifacts only; it never reruns application actions. `import-progress.json` permits recovery after an interrupted artifact copy, and `import-spec.json` preserves report and policy identity.

Choose **Test map** in a code project to explore its test tree, follow ordered steps, compare timings and open saved results. The map works with desktop, mobile and web projects. Give steps descriptive, non-sensitive names with `test.step`. Relay uses generic action names when no named steps are recorded.

To describe paths before the first run, add [relay.map.json](examples/cursor-ide/relay.map.json) at the project root. Use unique action labels and journey titles that exactly match test titles. Each route's destination must match the next route's starting state. Refresh the project after editing. Relay saves the declaration at launch and joins only an ordered sequence of matching named steps. A test with an ambiguous title remains unmapped.

See the [UI and CLI walkthrough](../../packages/site/content/docs/agents/e2e.mdx) for the complete project path. The package remains private to this workspace.

### Investigate a desktop failure

Open **Tests → Open map → Run history**, choose a test and a previous run, then select a step. The arrow beside **Run test** offers the modes that test supports. **Record diagnostic run** executes the test again. It can repeat side effects.

Use a dedicated foreground session on macOS 14.2 or later with Accessibility and Screen Recording access. Enable `"desktopTrace": true` in [relay.map.json](examples/cursor-ide/relay.map.json) for projects using Relay’s embedded desktop engine, then refresh tests. Run history shows available window video, process CPU and memory samples, and control layout counts. Keep recordings and screenshots private. Background checks require an unlocked Mac and an open, unminimized window behind another app. They omit video and screenshots because covered windows can show stale pixels.

### Measure one journey and export the results

From the repository root, use the [Cursor IDE setup](examples/cursor-ide/README.md) to pin an existing demo. The `saved` check only reads the sidebar. Choose a new output name each time.

```sh
pnpm benchmark:e2e:desktop --case saved --repeat 100 --out sidebar --dry-run
pnpm benchmark:e2e:desktop --case saved --repeat 100 --out sidebar --precompile
pnpm map:e2e:benchmark --benchmark sidebar --out "$PWD/sidebar.html"
```

The optional [Swift helper](scripts/desktop-helper/README.md) compiles once per batch. Each attempt starts a separate process. Check `examples/cursor-ide/.relay/benchmarks/sidebar/summary.json` under this package for first-pass results and timing. Compare like builds and launch modes. The offline HTML verifies saved reports and excludes images. Add `--allow-partial` to export an unfinished series with its recorded attempt count. Keep raw reports local.

### Plan coverage and manage exceptions

Preview affected tests with `pnpm e2e:change-plan --project packages/e2e/examples/cursor-ide --since HEAD --trust-project`. Discovery loads trusted project code. Unknown paths keep the full suite. See [change planning](scripts/change-plan/README.md) to enable the filter for pull requests. Keep full scheduled checks.

In **Quality**, an unexpired [quarantine entry](scripts/release-policy/README.md) marks an exact case’s failed assertion separately. Tests still run and keep their original verdicts. Worker failures and expired exceptions still need review.

## Run through Relay's process adapter

```ts
import { runE2EProject } from "@relay/e2e";

await runE2EProject({
  projectRoot: "/absolute/path/to/trusted-project",
  trust: "trusted-project",
  args: ["--config", "e2e.config.ts"],
  signal,
});
```

This launches the project's installed, pinned upstream CLI with argument arrays, without a shell. The config must include the reporter to import live events and evidence. Cancellation forwards SIGINT to upstream; e2e owns scheduling, retries, cleanup and its final verdict.

Tests, configuration, engines and reporters are executable code. The caller must obtain project trust **before** invoking this function. A child process is not a security sandbox. Do not run unfamiliar repositories just because a folder was opened.

## Separate verdicts

An e2e failure, blocked result or interrupted execution stays exactly that in `report.json`. `receipt.upstream` records its verdict and exit code. Relay's separate evidence gate can be `blocked`, `execution-not-passed`, `pending-review`, or `evidence-ready`; none of these rewrites upstream status or means organizational release acceptance.

An optional `obligations` list declares expected screenshot checkpoints by test ID, target ID and exact upstream `app.screenshot` label, with optional agent/repeat disambiguation. Use a one-based `occurrence` when labels repeat. Overlapping declarations are rejected as ambiguous. Import requirements are immutable for an execution; changed requirements require a new execution or explicit import revision. Checkpoints use the final attempt. For a serial group, each member contributes its own steps and the group owns their artifacts. Ambiguous variants remain unsatisfied. Without a declaration, there is no invented planned denominator. The standalone receipt keeps human review pending. The server project workflow projects captures into Relay’s existing Run history and human-review queue; imported captures do not automatically become approved references.

## Qualification

```sh
pnpm --filter @relay/e2e exec e2e-web install chromium
pnpm --filter @relay/e2e test
E2E_TELEMETRY_DISABLED=1 pnpm --filter @relay/e2e test:upstream
```

The final command uses the published upstream web engine and an owned local HTTP fixture. It runs the same test source directly and with the reporter, compares fixture/hook/conditional/data-variant/assertion/retry semantics, checks screenshot-only evidence, and compares direct/reporter-backed interrupted runs. Proof is written to `.relay/e2e-conformance/proof.json`. No model or physical device is required.

## Desktop and mobile projects

Choose **Tests → New test → Desktop** to create an editable native Mac test. For Calculator, enter `com.apple.calculator`, choose **Button**, enter `7` as the visible label and supply the absolute path of a new folder. Relay creates that folder and discovers the test. Choose **Source** to inspect it and **Run project** to launch a fresh app process and verify the control. The app’s OS-level state may persist across launches.

The Mac build includes the runner and desktop engine. Generated projects link to those dependencies or the ones in your source checkout. To move a project, copy its files without `node_modules` and run `npm install` in the copy.

### Record and replay on macOS

1. In **Tests → New test → Desktop**, choose a Mac app or enter its bundle ID. Select **Record**. Relay can open the selected app or use its current window.
2. Use the app. The floating panel shows the action count and lets you pause or stop. Only the chosen process is observed while active. A session ends when the app closes, after ten minutes or at 200 actions. If needed, allow Relay in macOS **Privacy & Security → Accessibility** and **Input Monitoring** and reopen it.
3. Stop and review the actions. Replace fragile positions with test IDs or labeled controls. Physical input requires explicit consent. Relay records scroll direction, not exact distance. Typing creates a blank step where supported. Supply non-sensitive example text. Remove private or unsupported actions and check that replay still makes sense without them.
4. Set **Expected result**. For Calculator, press Escape and click **7**, **+**, **8**, **=** during recording, then choose **Text** and enter `15`. Preview the generated E2E test and confirm that each step and the final result match your intent.
5. Name the test, choose a new project folder and **Save recording**. To create a suite, select **Record another test here after saving**. **Add to project** requires explicit trust and a compatible Relay-generated configuration. Relay checks the app, engine and physical-input settings and writes new files exclusively. It never replaces the first test. Each test is editable TypeScript under `tests/`. The reviewed JSON contains example text, control labels and checks.
6. Choose **Run project** or run one case. For a large suite, search by name or file and filter by the latest outcome, such as **Failed**, **Flaky** or **No result**. Choose **Plan suite** to estimate runtime and [save the test selection](SUITE.md) before connecting a worker. See [Run E2E on your own Macs](FLEET.md) for local execution, timing estimates, scheduling and evidence.

Use a test ID or a uniquely named control whenever possible. Place a visible or hidden check between actions, optionally within a named group. Give long operations an explicit timeout. A textbox click followed by a sample input produces an empty-field assertion, a fill and a value check. A key or standalone input uses the focused field. Avoid standalone input when focus can change. Physical clicks use the recorded window coordinates. Keep the same geometry. The recorder flags private events and unsupported combinations for review.

**Drags and canvas controls** use the [generic desktop driver](desktop/engine.ts) with physical input enabled. On native apps this driver leaves out Chromium launch flags. Review the path and confirm physical input. A drag uses 2 to 64 points inside one focused window with the left button and no modifiers. Window size and focus must match. Moving or resizing the window during a gesture can interrupt it. The recorder omits pressure and timing. Verify the result through a visible control. Run `pnpm test:e2e:gestures` on a test Mac to exercise capture, replay and rejection of a resized window.

**Browser sign-in** is an explicit review step. Replace a recording gap with **Use browser sign-in** or choose **Add browser sign-in**. Enter the pinned origin, exact approval button and browser confirmation. Check a visible account or workspace in the app immediately afterward. The [handoff guide](examples/desktop-sign-in/HANDOFF.md) covers test accounts and how to deliver one fresh link during replay. Project files never need a user cookie or one-time URL.

**Engine selection** follows the reviewed configuration. Native apps without position clicks or drags use the upstream `@e2e-dev/desktop` engine. For a recorded Chromium app, Relay suggests **Use a temporary Chromium profile** when it recognizes the bundled framework. Enable it manually for other compatible Chromium builds. This switches to a [generic E2E engine](desktop/engine.ts) that launches the selected bundle’s executable and reads the window via macOS Accessibility. It needs Swift and may bring the window forward. It handles embedded controls without a debugging pipe. For development applications that support a debug pipe, a regular `@e2e-dev/electron` project is also supported.

The temporary profile uses `--user-data-dir`. Verify that your app honors it. Keychain, application services and server data can persist. The embedded driver excludes secure controls and omits unrelated labels from diagnostic snapshots. It follows the focused window when there are several. Custom canvas assertions, the system menu bar and apps with incomplete accessibility support can still require handwritten tests. Each runner needs a dedicated unlocked session.

**Optional CUA export** is available for non-isolated recordings without drags or browser approvals. Run `replay.cua.js` one block at a time against the current app in a macOS CUA session. CUA checks the current state on demand. Let the UI settle before a check. It neither provisions a fresh profile nor runs in the fleet. E2E owns scheduled replay, timeouts and reporting.

For an automated recording test, build Relay Desktop and run `pnpm test:e2e:capture`. This opt-in test sends synthetic events only to a disposable local app. It checks that the recorder retained labels and a blank input, supplies reviewed text, then replays through E2E.

To exercise the recorder through the built Relay desktop app, run `pnpm --filter @relay/desktop build`, then run `RELAY_LIVE_RECORDER=1 ../../node_modules/.bin/e2e run --headed` from `packages/e2e/examples/relay-desktop`. Click **Record** when Relay opens the form. Perform the five Calculator actions above using physical input or CUA coordinate clicks. The test stops recording, checks the preview, saves a temporary project, runs it, verifies the result and removes the temporary folder.

Relay shows active named `test.step` calls while a project runs. During browser authentication, complete the provider prompts in the browser. If an upstream test signals unavailable credentials, the imported result is blocked and displays the sign-in reason. An ordinary missing-control assertion remains a failure.

Relay passes the trusted project’s targets and agent settings to upstream e2e. The UI, CLI, and full MCP profile use the same project service. A selected case runs on its configured target. Running the whole project can operate every configured app and device. e2e owns scheduling, device selection, and teardown. Keep devices used by these tests free of concurrent Relay sessions.

| Target          | Project setup                                                                                        |
| --------------- | ---------------------------------------------------------------------------------------------------- |
| Web             | `@e2e-dev/web` with its matching browser                                                             |
| Native macOS    | `@e2e-dev/desktop` with an app path or bundle ID, Accessibility and Screen Recording permissions     |
| Electron        | `@e2e-dev/electron` with an Electron project or a packaged executable that permits debugger switches |
| iOS and Android | `@e2e-dev/mobile` with the platform SDK and available devices                                        |
| Custom          | The project’s own e2e engine or an engine-free target such as an API test                            |

Use `agent.act`, `agent.assert`, and other e2e agent steps with a model configured in the project. The engine determines which actions are available. The macOS engine uses Accessibility by default. Its optional `physicalInput` mode can take focus and use the real mouse and keyboard.

### Record a desktop sign-in and chat

1. Start signed out. Record **Log In**, then approve the provider request in the browser. Relay observes only the selected process. Add a check after login for a control that appears only when signed in. A five-minute timeout allows an interactive handoff.
2. Record a new conversation in a disposable test workspace. Before sending, add checks for the intended destination, local environment and an empty conversation. Supply a harmless example in the blank input step during review. Never put credentials into example text. Only an explicit send action submits the request.
3. Verify the submitted text inside the transcript, then set the final result to the exact reply in that same group. Check the group’s accessible name. A notification elsewhere or the reply string appearing inside the longer prompt should not satisfy a scoped exact-text check.
4. Review and run once. A real message can remain in history and consume quota. For conditional flows or a random reply token, edit the TypeScript. [The live example](examples/cursor-fresh-live) keeps product-specific choices in the test, separate from both the recorder and its drivers.

Test the embedded driver with `pnpm test:e2e:embedded`. It launches a disposable local Electron fixture, fills a request and verifies a separate response with identical text already visible outside its group.

### Unattended browser approval for a desktop app

From a source checkout, install the matching headless browser with `pnpm --filter @relay/e2e exec playwright-core install chromium --only-shell`. In **Tests → Import code tests**, open [desktop-sign-in](examples/desktop-sign-in) and choose **Run project**. The sample uses an in-memory account, an Electron window and a fresh headless Chromium browser. All application requests stay on the loopback interface. No external account or personal browser profile is needed.

The sample presses **Sign in** and captures the link the app would send to the default browser. Chromium approves the one-time request. The desktop app then claims a separate session, verifies the expected account and sends a unique greeting to the local fixture. The test checks the sent text under **You** and the service’s acknowledgment under **Local reply**. It also checks that a client without the desktop session gets HTTP 401 both before and after sign-in. No message leaves the Mac.

Run `pnpm --filter @relay/e2e test:desktop-sign-in` for the browser isolation checks and the desktop example. The Relay Desktop suite also runs the project through the import dialog and checks that the final screenshot is pending review.

For a trusted project that controls its sign-in service, expose the fresh handoff URL through a test hook and issue a short-lived cookie for a dedicated, least-privileged QA account. Provide a function that returns `{ origin, name, value }` from the issuer. Keep that cookie and the one-time URL out of test labels, source control and logs.

```ts
import { approveBrowserSignIn } from "@relay/e2e/browser-sign-in";

await approveBrowserSignIn({
  origin: "https://auth.qa.example.com",
  handoffUrl: await desktopHarness.takeSignInLink(),
  session: issueTestAccountSession,
  approveButton: "Continue as Relay QA",
  confirmationText: "Desktop connected",
});
await expect(screen.getByRole("heading", "Welcome, Relay QA")).toBeVisible();
```

Pin the exact HTTPS origin independently of the link. Only `127.0.0.1` can use plain HTTP. The helper requires a single-origin page with an identifiable approval button and confirmation text. It blocks redirects, cross-origin requests, service workers and WebSockets. An unavailable session or an initial 401/403 response marks the run blocked. A broken approval flow fails the test. Apps using a third-party provider or MFA still need the operator to sign in.

### Local desktop smoke tests

Open an example folder via **Tests → Import code tests** to run it through Relay, or run the upstream tests directly from the repository root.

- `pnpm test:e2e:macos` expects Calculator in basic mode, verifies the keypad, saves a screenshot, and tests adding 7 and 8 and clearing the display. See [calculator](examples/calculator).
- `pnpm test:e2e:cursor:fresh` opens the installed [Cursor welcome screen](examples/cursor-fresh) with a temporary user data directory. It checks **Log In** and **Sign Up** without submitting credentials. Its Swift reader targets the launched process by PID. Teardown closes only that child and removes its profile.
- `pnpm test:e2e:relay-desktop` builds and launches [Relay Desktop](examples/relay-desktop) with an isolated local server and temporary state. The suite covers canceling import, reading test source, running a single Calculator test, finding the result through search, and running the fresh Cursor project from a compact window. It also downloads a suite for 800 fixture tests and verifies that replacing one case prevents dispatch. These tests need an unlocked Mac with Accessibility and Screen Recording permissions, Swift, Calculator and Cursor. They do not send messages.
- `pnpm test:e2e:cursor` checks the **New Chat** and **Search** buttons in the running Cursor app. Open Cursor with the English sidebar visible. The [Cursor example](examples/cursor) only reads controls.
- `pnpm test:e2e:cursor:ide` runs the [Projects and Cloud Agents suite](examples/cursor-ide/README.md). It checks draft cancellation, scratch workspaces, platform selection and local isolation. Pin a saved demo to recheck its answer without sending a message. The separate live project requires explicit opt-in. The same navigation map drives the tests and the offline timing report.
- `pnpm test:e2e:relay-desktop:live` builds and opens Relay Desktop, imports [the live project](examples/cursor-fresh-live) through **Tests**, and selects **Run project**. To run from your own Relay window instead, import `packages/e2e/examples/cursor-fresh-live` directly. The project launches a temporary profile, presses **Log In**, and waits up to five minutes for authorization in the default browser. Complete the provider’s prompts there. After the desktop app signs in, the test selects a local scratch chat, sends a real message and verifies separate sent and reply text in the transcript. The run uses account quota and can leave a conversation in the account. The test removes the temporary profile on teardown. No browser password or verification code belongs in test files, environment variables, or reports.
- `pnpm test:e2e:cursor:message` runs the separate [live test](examples/cursor-message/tests/message.e2e.ts). It brings Cursor forward, opens **New Chat**, selects **Start from scratch** and **This Mac**, and sends one real prompt. It verifies the exact sent message and a separate unique reply in the chat transcript. Each run can consume account quota and leaves a conversation in history. Retries are disabled. This requires an existing session and skips the sign-in provider.

Existing-session examples use explicit `attach: "read"` or `attach: "interact"` on the [embedded engine](desktop/engine.ts). Attachment requires one matching process. The recorder generates a fresh launch. Only the isolated welcome test belongs in a routine smoke run without account setup. Never schedule the live examples with personal accounts.

### e2e and Codex CUA syntax

Codex provides `cua.getApp("Cursor")` in the computer-use REPL. The standalone e2e runner uses its configured engine. Both can operate the same window. In CUA, read `await app.getAXState()` to find the current element indices and refresh them after the window changes. In e2e, locators resolve on each action and assertions poll until their deadline.

| Action           | e2e                                                                        | Codex CUA                                                                     |
| ---------------- | -------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Open a chat      | `await screen.getByRole("button", "New Chat").tap()`                       | `await app.click(newChatIndex)`                                               |
| Enter the prompt | `await screen.getByRole("textbox", "Prompt").fill(message)`                | `await app.click(promptIndex)` then `await app.paste(message)`                |
| Send             | `await screen.getByRole("button", "Send message").tap()`                   | `await app.click(sendIndex)`                                                  |
| Check the reply  | `await expect(transcript.getByText(reply, { exact: true })).toBeVisible()` | Read `await app.getAXState()` again and check the text inside the transcript. |
