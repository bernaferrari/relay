# Relay support for upstream e2e

Opt-in, pinned integration for `e2e@0.26.1`. Relay's existing visual/YAML execution remains available. This package runs the real upstream program; it never translates TypeScript into Relay instructions.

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

See the [UI and CLI walkthrough](../../packages/site/content/docs/agents/e2e.mdx) for the complete project path. The package remains private to this workspace.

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

Relay passes the trusted project’s targets and agent settings to upstream e2e. The UI, CLI, and full MCP profile use the same project service. A selected case runs on its configured target. Running the whole project can operate every configured app and device. e2e owns scheduling, device selection, and teardown. Keep devices used by these tests free of concurrent Relay sessions.

| Target | Project setup |
| --- | --- |
| Web | `@e2e-dev/web` with its matching browser |
| Native macOS | `@e2e-dev/desktop` with an app path or bundle ID, Accessibility and Screen Recording permissions |
| Electron | `@e2e-dev/electron` with an Electron project or a packaged executable that permits debugger switches |
| iOS and Android | `@e2e-dev/mobile` with the platform SDK and available devices |
| Custom | The project’s own e2e engine or an engine-free target such as an API test |

Use `agent.act`, `agent.assert`, and other e2e agent steps with a model configured in the project. The engine determines which actions are available. The macOS engine uses Accessibility by default. Its optional `physicalInput` mode can take focus and use the real mouse and keyboard.

### Local desktop smoke tests

Open an example folder via **Tests → Import code tests** to run it through Relay, or run the upstream tests directly from the repository root.

- `pnpm test:e2e:macos` expects Calculator in basic mode, verifies the keypad, saves a screenshot, and tests adding 7 and 8 and clearing the display. See [calculator](examples/calculator).
- `pnpm test:e2e:cursor:fresh` opens the installed [Cursor welcome screen](examples/cursor-fresh) with a temporary user data directory. It checks **Log In** and **Sign Up** without submitting credentials. Its Swift reader targets the launched process by PID. Teardown closes only that child and removes its profile.
- `pnpm test:e2e:relay-desktop` builds and launches [Relay Desktop](examples/relay-desktop) with an isolated local server and temporary state. The suite covers canceling import, reading test source, running a single Calculator test, finding the result through search, and running the fresh Cursor project from a compact window. These tests need an unlocked Mac with Accessibility and Screen Recording permissions, Swift, Calculator and Cursor. They do not send messages.
- `pnpm test:e2e:cursor` checks the **New Chat** and **Search** buttons in the running Cursor app. Open Cursor with the English sidebar visible. The [Cursor example](examples/cursor) only reads controls.
- `pnpm test:e2e:relay-desktop:live` builds and opens Relay Desktop, imports [the live project](examples/cursor-fresh-live) through **Tests**, and selects **Run project**. To run from your own Relay window instead, import `packages/e2e/examples/cursor-fresh-live` directly. The project launches a temporary profile, presses **Log In**, and waits up to five minutes for authorization in the default browser. Complete the provider’s prompts there. After the desktop app signs in, the test checks the account menu, selects a local scratch chat, sends a real message and verifies separate user and assistant entries. The run uses account quota and can leave a conversation in the account. The test removes the temporary profile on teardown. No browser password or verification code belongs in test files, environment variables, or reports.
- `pnpm test:e2e:cursor:message` runs the separate [live test](examples/cursor-message/tests/message.e2e.ts). It brings Cursor forward, checks for **Log Out** in the account menu, opens **New Chat**, selects **Start from scratch** and **This Mac**, and sends one real prompt. It verifies the sent text under **You** and a unique reply under **Agent**. Each run can consume account quota and leaves a conversation in history. Retries are disabled. This requires an existing session and skips the sign-in provider.

The two existing-session Cursor projects need one open window, the vendor/agent-device submodule, Swift and Accessibility permission. The [native desktop engine](https://e2e.com/docs/desktop) launches and closes its own copy. Cursor 3.36.4 rejects the Electron engine’s debugging pipe. The [Cursor engine](examples/cursor/engine.ts) uses e2e’s [custom engine API](https://e2e.com/docs/writing-an-engine) and the macOS accessibility tree to drive the running app. It filters controls before returning them to e2e. The test report includes the generated prompt and reply, with no screenshots.

### e2e and Codex CUA syntax

Codex provides `cua.getApp("Cursor")` in the computer-use REPL. The standalone e2e runner uses its configured engine. Both can operate the same window. In CUA, read `await app.getAXState()` to find the current element indices and refresh them after the window changes. In e2e, locators resolve on each action and assertions poll until their deadline.

| Action | e2e | Codex CUA |
| --- | --- | --- |
| Open a chat | `await screen.getByRole("button", "New Chat").tap()` | `await app.click(newChatIndex)` |
| Enter the prompt | `await screen.getByRole("textbox", "Prompt").fill(message)` | `await app.click(promptIndex)` then `await app.paste(message)` |
| Send | `await screen.getByRole("button", "Send message").tap()` | `await app.click(sendIndex)` |
| Check the reply | `await expect(agent.getByText(reply)).toBeVisible()` | Read `await app.getAXState()` again and check the text inside the Agent group. |
