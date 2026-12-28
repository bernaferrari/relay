# Relay

**Record a test once. Replay it from the app, a terminal, or a coding agent.** Relay drives a browser, Mac app, Android device, or iPhone and saves the steps and screenshots locally. Recordings and [local browser tests](#run-a-browser-test-from-git-without-a-model-key) work without a model key.

[Quick start](#quick-start) · [First test](./docs/FIRST_TEST.md) · [Coding agents](#for-coding-agents) · [Documentation](https://relay-lime-pi.vercel.app/docs) · [MIT license](./LICENSE)

<a href="./packages/site/public/images/rail-review.webp">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./packages/site/public/images/rail-review-dark.webp" />
    <img src="./packages/site/public/images/rail-review.webp" width="100%" alt="Relay shows the recorded click on Reserve seats and a check for Booking confirmed." />
  </picture>
</a>

## Test a release

Run an existing Playwright suite with `relay playwright run ./shop`, create a native Mac test under **New test → Desktop**, or split a saved suite across CI runners. In **Runs**, use **Coverage** to check a build and **Investigations** to inspect related failures. See [release testing](./packages/cli/README.md#release-testing-in-relay) for repeat attempts, repair proposals and issue delivery.

### Multiple phones and SMS verification

Run saved tests on Android and iOS in parallel. In **Add step → Phone verification**, choose **Operator** for assisted sign-in or **Automatic** for a staging app connected to the [self-hosted QA lab](packages/qa-lab/README.md). A dedicated Android phone confirms delivery of a synthetic SMS. Relay enters the test value on another device and verifies the signed-in screen. Several Macs can share the same receivers. [Set up a phone lab](docs/PHONE_LAB.md).

### Desktop testing on your own Macs

In **Tests**, open an imported project and choose **Plan suite**. Pick the target and download `suite.json`. Relay can [require the exact list of tests](packages/e2e/SELECTION.md) before a worker starts. Without a project, create a starter file with `pnpm e2e:suite init --out ./suite.json`. Preview it without a runner using `pnpm e2e:suite preview --suite ./suite.json --tests 800 --machines 0`. Keep that file when you add a [local Mac or scheduled workers](packages/e2e/SUITE.md). If your CI runners have separate disks, [transfer the plan and collect results as job artifacts](packages/e2e/FLEET.md#private-ci-without-a-shared-filesystem). [Run history](packages/e2e/HISTORY.md) tracks missing coverage and changes in outcomes across builds. After scheduling a suite, [audit the expected windows](packages/e2e/AUDIT.md) to catch missed runs even when the most recent result passed.

[Open Fleet in a browser](packages/e2e/HOST-WEB.md) to follow live runs, investigate failures and rerun tests. Try `pnpm fleet:web:demo` locally or connect a team through Google Workspace, Okta or another OpenID Connect provider.

[Pair Macs and investigate failures](packages/e2e/deploy/mac-agents/README.md) from the web dashboard. Use the [operations guide](packages/e2e/deploy/operations/README.md) to rehearse recovery, set CI gates and schedule reports.

Open **Devices → Fleet** to estimate capacity or [try a live two-worker rehearsal](packages/e2e/HOST.md#manage-the-fleet-in-relay). For Macs on separate disks, [run a self-hosted coordinator](packages/e2e/HOST.md) locally or on a [private Google Cloud VM](packages/e2e/HOST-GOOGLE-CLOUD.md). The coordinator schedules reviewed E2E suites, reserves shared test devices and keeps interrupted launches on hold. Try `pnpm e2e:host:rehearse --tests 800 --machines 5 --out ./coordinator-demo` to check the queue, workers and release report locally. The demo uses offline tests and five processes on one computer.

Start with `pnpm e2e:monitor` for an interactive capacity estimate. No project or worker is required. On one computer, `pnpm e2e:rehearse --out ./first-rehearsal` exercises 800 offline cases with five separate worker homes. Open `first-rehearsal/monitor.html` for the summary and `first-rehearsal/results.html` for individual cases. These timings measure the scheduler and fixture only.

Use **Tests → New test → Desktop** to [record or author a Mac test](packages/e2e/README.md#record-and-replay-on-macos). Add checks, save several cases into one E2E project, then run it locally or [distribute a suite across private Macs](packages/e2e/FLEET.md). Each machine can pull the next available batch. An offline report shows missing results, slow cases and the first failure.

To find missing checks on observed paths, run `relay gaps Shop --base origin/main --out ./review` in the repository under test. Review the [proposed tests and change associations](packages/cli/README.md#find-missing-checks-before-a-release). Use **Runs → Investigations → Compare runs** to inspect where recorded steps first diverged. The separate `pnpm test:effectiveness` benchmark measures which seeded defects the offline train sample catches.

## Quick start

Install Git, Node.js 24+ and pnpm 12. From a terminal, run

```bash
git clone https://github.com/bernaferrari/relay.git
cd relay
pnpm quick-start
```

This prepares the device runtime, installs dependencies from the lockfile, checks your setup and starts Relay. If no supported browser is installed, the launcher downloads Chromium using Playwright. Open the local URL printed in the terminal. Next time, use `pnpm quick-start --launch-only`. Add `--desktop` to launch the desktop app. See [installation](./packages/site/content/docs/getting-started/installation.mdx) for manual setup.

On a new workspace, choose **Try sample → Start recording**. Click **Reserve seats** and accept the suggested check for **Booking confirmed**. Choose **Stop and review**, name the test, save it and select **Run**. The bundled sample makes no real purchases. For a website of your own, use the address field or select a detected local port.

### Run a browser test from Git without a model key

Start the sample in a second terminal with `node examples/rail/server.mjs`. Run the [booking test](./examples/rail/booking.yaml) from the Relay checkout.

```bash
pnpm relay ci examples/rail/booking.yaml --device browser --confirm --junit booking.xml
```

```yaml
name: Reserve train seats
id: rail-reservation
mode: local
url: http://127.0.0.1:4173/
steps:
  - Click "Reserve seats"
  - check: '"Booking confirmed" is visible'
```

Restart the sample with `--sold-out` and run the same command. The check fails and shows what appeared on screen. Each run keeps screenshots locally. The file is enough to repeat the test in a new workspace with the same website and a browser. Relay charges no fee per run. You supply the computer or CI runner.

In **New test → Website → Describe steps**, choose **Try the train booking sample** or write one [quoted command](./packages/site/content/docs/agents/test-files.mdx) per line. The editor shows when the whole test can run locally. Choose **Create test → Run**. If Relay asks for approval, review the destination and steps before choosing **Allow and run once**. In YAML, `mode: local` rejects unsupported commands before execution.

For your own app, run `relay init --url http://localhost:3000 --expect "Welcome"` from your project with a heading you expect to see. Review the generated file before running `relay ci .relay/tests/smoke.yaml --confirm`.

### Test different train booking outcomes

To control the outcome, record a separate test against the standalone sample. In a second terminal, run the [sample site](./examples/rail) from the Relay folder. It only runs on your machine and makes no real bookings.

```bash
node examples/rail/server.mjs
```

1. In Relay, choose **Tests → New test → Website → Record actions**. Enter `http://127.0.0.1:4173` and select **Start recording**.
2. Click **Reserve seats** inside the preview. Wait for **Booking confirmed**.
3. Choose **Add check or wait → Check it is on screen**, enter `Booking confirmed` in **Text on screen**, then **Add step**.
4. Choose **Stop and review**, name the test **Reserve train seats**, and select **Save test**.
5. Select **Run**, then **Open report**. The first run should pass.

## How it works

The recording captures what you did. The check states what must happen. To see why that matters, stop **only the sample server** with Ctrl+C and restart it with a sold-out train.

```bash
node examples/rail/server.mjs --sold-out
```

From the report, choose **Test details → Run**. The click still works, but the page says **Train sold out**. In **Open report → Screenshots**, select the first step. The second screenshot is marked **Missing** because the confirmation check failed before Relay could capture it.

<a href="./packages/site/public/images/rail-failed.webp">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./packages/site/public/images/rail-failed-dark.webp" />
    <img src="./packages/site/public/images/rail-failed.webp" width="100%" alt="The failed run shows Train sold out on the ticket where the test expected Booking confirmed." />
  </picture>
</a>

Use `--missing` to remove the reservation button or `--slow` to delay the confirmation by 2.5 seconds. Stop the sample to test an offline server. Run `pnpm test:rail` to check all five outcomes in an isolated workspace.

### Measure setup and replay reliability

- In a fresh checkout, run `node scripts/quick-start.mjs --benchmark`. It times installation, startup, recording the bundled sample and getting the first passing replay. The check fails after a result over two minutes. Cloning the repository and installing Node and pnpm are outside the timer. Local caches affect the result.
- Run `pnpm benchmark:replay` for 100 consecutive replays of one saved Chrome test. At least 99 must pass. Relay then checks the sold-out, missing-button, slow and offline outcomes separately. Each replay needs its own report. This measures repeatability on this machine and sample.

Restart the sample without `--sold-out` and rerun the saved test to see it pass again. The [walkthrough](./docs/FIRST_TEST.md) explains how to read the result and adapt the test to your app.

## For coding agents

[Connect your agent](./packages/site/content/docs/agents/start.mdx) with one command once Relay is running. From the project under test, replace the path and choose `codex`, `claude`, or `cursor`.

```bash
node /absolute/path/to/relay/scripts/relay.mjs init --agent codex --url http://localhost:3000
```

Explore offline with `pnpm relay search login`, `pnpm relay examples checkout`, `pnpm relay guide --agent` and `pnpm relay manifest --json` from this checkout.

Claude Code, Cursor, and Codex can use the same local tests and reports through the CLI or MCP. With Relay and the sample running, try this from the Relay folder in another terminal.

```bash
pnpm relay run "Reserve train seats" --device browser
pnpm relay runs
```

If the CLI prints **PASSED** and pnpm reports exit code **10**, the checks passed and screenshots are waiting for review. Open **Screenshots** in the report to review them.

Use `pnpm relay inspect "YOUR_RUN_ID"` with the ID from the run list. For a failed run, `pnpm relay fix "YOUR_RUN_ID"` prepares a [prompt for your agent](./packages/site/content/docs/agents/fix.mdx) with evidence and a rerun command. Add `--json` for structured output. The [CLI guide](./packages/site/content/docs/agents/cli.mdx) covers other commands.

| Exit code | Meaning                    | Next step                                         |
| --------- | -------------------------- | ------------------------------------------------- |
| `0`       | Passed                     | Read the report if you need evidence.             |
| `1`       | A test failed              | Inspect the failing step before changing the app. |
| `3`       | Could not run              | Check the service, device, and sign-in.           |
| `10`      | Passed with review pending | Review the requested screenshots.                 |

For Claude Code with the default local service on port 8787, build and register the MCP connector from the Relay folder.

```bash
pnpm --filter @relay/mcp build
claude mcp add relay -- node "$PWD/packages/mcp/dist/relay-mcp.js" --server http://127.0.0.1:8787 --credential-source none --profile qa
```

See [MCP setup](./packages/site/content/docs/agents/mcp.mdx) for Cursor, Codex, authenticated services, and live device control. The [agent plugin](./plugins/relay-proof/README.md) includes workflows for checking a change.

## Platforms

| Target                                                          | Requirements                                         |
| --------------------------------------------------------------- | ---------------------------------------------------- |
| [Websites](./packages/site/content/docs/devices/browser.mdx)    | Chrome, Chromium, or Edge                            |
| [Android](./packages/site/content/docs/devices/android.mdx)     | A phone or emulator and `adb`                        |
| [iPhone and iPad](./packages/site/content/docs/devices/ios.mdx) | A Mac with Xcode and a simulator or connected device |

## Working with your own app

- **[Record a flow](./packages/site/content/docs/workflows/recording.mdx).** Check for a message that appears only after a successful action, such as “Your order has been placed.” Avoid order numbers that change on every run.
- **[Keep tests in Git](./packages/site/content/docs/agents/test-files.mdx).** For a simple browser recording, choose **More test actions → Copy portable YAML** or run `relay show "Reserve train seats" --portable > booking.yaml`. The file runs in a fresh workspace. Captured typing and unsupported steps block portable export. Standard YAML with recorded references still needs the original workspace.
- **[Configure a model](./packages/site/content/docs/getting-started/installation.mdx).** Freeform actions and visual judgments require a provider. Model-assisted steps can send screen content to that provider. See [evidence and privacy](./packages/site/content/docs/reference/evidence.mdx).
- **[Review screenshots](./packages/site/content/docs/workflows/review.mdx).** A text check can pass even when a button overlaps the price. Inspect the image before approving its appearance.
- **[Explore the map](./packages/site/content/docs/workflows/map.mdx)** to see how screens connect, or [run a plan](./packages/site/content/docs/workflows/data-sets.mdx) across inputs and devices.

## Contributing

```bash
pnpm run check
pnpm typecheck
pnpm test
pnpm test:recorded-browser
pnpm test:portable
pnpm dev:site
```

The browser check records a local checkout, breaks it, and verifies the repair in Chrome. See the [website guide](./packages/site/README.md) for documentation builds.

## License

[MIT](./LICENSE) © Bernardo Ferrari

### Evaluate a live coding agent

Build the connector with `pnpm --filter @relay/mcp build`. Run `pnpm benchmark:agent-live` for a scripted Chrome baseline, or `node --import tsx scripts/recorded-browser-check.mjs --agent --interactive` for an agent session. The harness creates a temporary website and Relay workspace, records checkout, and changes the outcome between three rounds. It deletes the workspace on exit.

In interactive mode, read the JSON lines with the available tools and task. Send one JSON line per call, for example `{"tool":"relay_status","arguments":{"targetKind":"browser"}}`. Return `{"answer":{"runId":"…","status":"passed"}}` or include `expected` and `saw` for failures. Inspect failures before answering. Use only the fixture browser. The evaluator allows 16 calls per round and five minutes total. The final JSON reports correct answers, tool sequences, response bytes and elapsed time. Keep only that summary when comparing agents. The scripted baseline measures the connector independently of model performance.
