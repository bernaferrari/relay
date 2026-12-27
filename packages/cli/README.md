# @relay/cli

Relay is a local-first verification tool for web, mobile and desktop products. The `relay` command starts or attaches to the local Relay service, saves Tests, runs them, and returns evidence-backed verdicts.

## Run from source

Follow the [workspace setup](https://github.com/bernaferrari/relay#quick-start) with Node.js 24 or newer. In a second terminal, open the Relay folder and run the following commands.

```bash
pnpm relay --help
export RELAY_CLI="$PWD/scripts/relay.mjs"
```

The CLI prints help without arguments. Run `pnpm dev:web` in the Relay folder to open the visual workspace.

## Start in a web project

In the same shell where you set `RELAY_CLI`, change to your project's root.

```bash
node "$RELAY_CLI" init
node "$RELAY_CLI" ci .relay/tests --confirm
```

The first command detects a running local development server when possible, writes `.relay/config.json` and `.relay/tests/smoke.yaml`, and prints the next commands. Configure a model key in the workspace before running plain-English tests, or record exact actions in the app for model-free replay.

## Run an existing Playwright suite

From a trusted checkout with Playwright already installed, run the existing tests directly.

```bash
relay playwright run
relay playwright run ./shop --name shop --json -- --project=chromium --grep checkout --retries=2
relay playwright run ./shop --name shop --commit "$GITHUB_SHA" --build-id "$BUILD" \
  --output results.json --junit junit.xml --export evidence --reproduce-failures \
  -- --project=chromium --workers=2 --shard=1/2
```

Relay invokes the project's installed runner with the original config, fixtures, hooks, retries and reporters. It executes local repository code with your environment. The command never installs a runner. Put Playwright options after `--`. The earlier `--project` selects a Relay project. Use the same `--name` across checkout paths so Relay can identify a test across CI jobs. Without it the project directory identifies the suite.

By default Relay follows the project's retry policy. For a disposable environment, `--reproduce-failures` requests Playwright's `--retries=1` and uses the first failure for CI, even if the retry passes. Playwright controls which tests run again, including hooks, failed setup, sign-in and serial groups. Test-level retry settings can override the default. Do not combine this option with an explicit Playwright `--retries`. The imported Run retains the native outcome and every recorded attempt.

Use `--output` for a Relay CI report and `--junit` for test dashboards. The JSON report groups matching symptoms within a Playwright target, links the source file and line, and compares recorded attempts. A repeated symptom can help reproduce a bug. It does not prove its cause. Missing or withheld details leave a repeat inconclusive. A nonzero runner exit, a failed teardown or a suite with only skipped or expected failures cannot produce a passing gate.

`--export` writes a passive HTML walkthrough and a portable trace pack under each Run ID in the chosen folder. Open `walkthrough.html` to compare the recorded steps, errors and screenshots offline. Output paths resolve from the invoking directory. Treat the files like test logs and restrict artifact access to people allowed to view the test data.

Each selected test produces a local Run with attempt history, check and hook steps, source location and final outcome. The command also retains up to 25 PNGs of at most 16 MiB each per attempt, from in-memory attachments or the Playwright output directory. Other attachments, traces and videos stay with Playwright. Relay's redaction mode suppresses imported screenshots and detailed errors. Playwright controls its own reporters and artifacts independently.

Set `RELAY_RUNS_DIR` to the same directory as your local Relay server to see the results in the app. Use `relay proof report --run <id>` for a local report. The command works offline without a server and does not upload results. It uses Playwright's additional reporter hook (`PW_TEST_REPORTER`, tested on 1.66.1). Move any existing reporter set through that variable to your Playwright config before running.

With `--json`, stdout contains the Relay result and Run IDs. Playwright console output goes to stderr. Exit codes are 0 for an accepted suite, 1 for unexpected test results, 3 for a blocked suite or no tests executed, and 7 for interruption. Skipped and expected-failure tests do not count as verified passes in Relay.

For tests that verify a missing authentication precondition, throw an error beginning with `Sign-in required.` after confirming the sign-in screen. Relay marks these tests blocked and keeps unrelated assertion failures separate.

From the Relay source checkout with Chromium installed for Playwright, run `node scripts/playwright-acceptance.mjs` to exercise the import on a disposable offline store. It checks 25 Runs, a shared sign-in failure, an incorrect discount, an intermittent failure, and a stale locator. It then applies a fixed, reviewed selector change to the temporary spec and verifies the original assertion in a fresh browser.

## MCP

Follow the [MCP guide](https://github.com/bernaferrari/relay/blob/main/packages/site/content/docs/agents/mcp.mdx) to build the connector and attach an agent to the running service.

Use `node "$RELAY_CLI" guide` for task-specific CLI and MCP guidance.

## Release testing in Relay

### Choose a suite

- For saved tests, run `relay ci Shop --commit "$SHA" --build-id "$BUILD" --output results.json`. Use the SHA and build actually deployed to the test environment. These flags attach provenance. They do not deploy an artifact.
- For an existing Playwright repository, run `relay playwright run ./shop --name shop --commit "$SHA" -- --project=chromium`. Keep configuration, hooks, fixtures, retries and assertions in the project. The local runner executes trusted code.
- For a native Mac app, open **Tests → New test → Desktop** on a trusted local development host. Provide the app bundle ID or path, a visible control to check, and a new folder. You can also open an existing [E2E project](../e2e/README.md). Run a project only if you trust its code. A fresh launch alone does not erase shared app data or sign you in.

### Find missing checks before a release

```sh
relay gaps Shop
relay gaps Shop --base origin/main --out ./review --json
```

This read-only planner joins the App Map with recent runs that retained recognizable screens. It includes draft routes saved during exploration, even before a first run. A visit counts the screen pair across the recent run window. Different taps leading to the same screen share that count. If the map has several routes between two screens, each needs its own linked check. Screenshots identify the latest observation of each endpoint and can come from different runs.

The plan lists Tests without an enabled check, screens with no recent visit, screen identities to review and paths without a directly linked check. A check counts for a route only when it follows a saved landing in the same sequence. A check inside a different branch, a disabled check or a visit in a passing run cannot establish that link. Text-only, reusable and target-specific actions can require manual comparison. This is a list of review candidates, never a coverage percentage.

With `--base`, run from the project under test. Relay compares committed HEAD to the Git merge base and prioritizes paths whose saved screen names share words with changed files. The `proposals` array suggests existing Tests by name and recorded screens in the same association format used for change verification. They carry `review.status = proposed`. Review the file paths and behavior before creating a reviewed association. Unmatched files stay visible. Keep running required tests, since the name match can miss dependencies.

With `--out`, choose a new folder. Read `plan.json` and review the generated `.yaml.draft` files for unlinked, unambiguous paths. Relay leaves ambiguous routes, unknown screens, handoffs and existing recordings for manual review. The files contain inferred actions and a suggested destination check. Check the account, supply the starting URL if needed, replace the example check with a specific expected result, and rename only reviewed drafts to `.yaml`. Run `relay apply ./review` to save the reviewed files. Folder imports ignore the draft extension. Description-based steps can contact a model when run.

### Review the release

Open **Runs → Coverage**. Select the exact build or commit. The default combines the latest results from different builds. A row represents a saved test on an observed setup, a saved test without history, or a code test known from an imported run. A selected release with no result for that row shows a gap. Nothing in this view estimates how many user journeys have yet to be written.

Open a row to inspect its evidence or start a saved test that has no result. The passing count excludes pending reviews, detected flakiness and results from before a test edit. The history dots run from oldest to newest. Without a selected build, the flakiness heuristic can include changes between releases.

**Runs → Investigations** groups matching failure summaries within a project, platform and build. It links to the nearest earlier pass. Use **Show … with a later pass** to bring back failures followed by a clean, non-overlapping pass on the same setup. The original evidence remains available. Runs with missing proof of identity, flaky retries or outstanding reviews cannot clear a failure. Saved tests require matching frozen plans and inputs. Playwright comparisons require a stable test identity, target and commit. Imported desktop projects without a verified build remain visible. Each row opens the original report, including its screenshots. With a configured destination, review the issue draft there before sending. See [delivery and identity configuration](../server/README.md).

In **Investigations**, choose **Compare runs** to inspect the first recorded difference next to an earlier clean pass on the same setup, or a later pass if no earlier one exists. Use **Show last captures** to see where each run stopped. Step differences can reflect different setup or branch choices.

### Reproduce failures and propose a repair

Use a disposable environment with accounts and data that tolerate repeated actions.

```sh
relay ci Shop --device browser --workers 2 --cold --commit "$SHA" \
  --reproduce-failures --propose-repairs --output results.json --junit junit.xml
```

- The default performs one attempt. Reproduction pins the saved test revision, then repeats eligible failed tests once. Sign-in interruptions, blocked and cancelled runs are excluded. Actions may execute twice. A cold start requests the runner's cold setup. Reset server-side data separately.
- The first attempt determines the test verdict, CI gate and JUnit result. The JSON report's `investigations` contains grouped cases, the repeat verdict and a repair handoff where a failed step was recorded. A passing repeat suggests an intermittent problem. Matching failures on repeat warrant inspection in the original app.
- Proposal generation is optional. Relay inspects the recent repair queue, bounded to the latest 500 runs and 500 targets. It requires a successful observed replacement for the exact control, test and revision. If repeated, the failure must match. The server validates the evidence before creating a reversible proposal. One proposal advances the revision, so Relay groups equivalent checks, submits one change and defers others. Check `repairs` for the proposal ID, deferred targets and incomplete lookups.
- Review the proposal and its original evidence in Relay. Proposal creation never approves a selector, removes a check or accepts a baseline.

Each saved-test or Playwright investigation case also includes `triage`. Its signal and next action reflect that individual attempt, even when the group contains mixed repeat outcomes. Where available, `firstFailedStep` and `firstDifference.position` are one-based positions within the recorded steps. A retry can diverge before the failing step. Playwright compares the first and last attempts without copying step names or raw errors into triage. The original gate and repair approval requirements still apply.

### Verify an approved selector repair

Once a reviewer approves a proposal, use its ID from `repairs.proposals` in the original CI report. Keep the source runs available and use the same device and test data.

```sh
relay ci Shop --verify-repair "$PROPOSAL_ID" --device browser \
  --output verification.json --junit verification.xml
```

Relay checks the source failures and the reviewed change, then runs the original saved Test once at the exact approved App Map revision. It refuses pending, reverted or stale proposals before starting a Test. Run this command before editing the map again. Omit test files, `--test`, `--shard`, `--propose-repairs` and `--reproduce-failures`.

The JSON report's `repairVerification` links the proposal, revisions, source runs and checks to the new run. A verified result requires the same executable checks, the approved selector without another fallback, passing evidence and no outstanding screenshot reviews. A failed Test exits 1, missing proof blocks CI with exit 3 and pending review exits 10. The original failed run remains unchanged.

### Split work across machines

Give each host the same suite with unique test names, the same source revision and its own account or isolated data. For a three-host pool, run one command on each host. Change `INDEX` to 1, 2 and 3 respectively.

```sh
relay ci Shop --workers 2 --shard "$INDEX/3" --commit "$SHA" \
  --output "results-$INDEX.json" --junit "tests-$INDEX.xml"
```

Relay sorts by test name and distributes tests round-robin. Each host starts up to two concurrent tests, subject to device and account locks. There must be at least one ready test per shard. Require every shard in CI, retain each report, and run proposal generation separately on one host after the shards finish. CI orchestration owns machine provisioning and failed-host replacement.

The [GitHub Action](../../action.yml) accepts `workers`, `shard`, `commit`, `build-id`, `cold`, `reproduce-failures` and `propose-repairs`. Use a CLI release containing these options, unique artifact names and a different comment key per matrix job. To run a trusted Playwright project, first install its dependencies and browsers on the runner. Set `playwright-directory` to a folder in the checkout and optionally `playwright-project` to a named Playwright project. The action forwards workers and shard to Playwright. Omit `tests`, `device`, `cold` and `propose-repairs` in this mode. The action uploads the reports and offline evidence from this invocation. Set `comment: false` to disable the pull request comment.

### Exercise the integration locally

From a checkout with dependencies and Chromium installed, run `node scripts/playwright-acceptance.mjs`. The disposable store includes auth failures, an outdated control, a wrong total and an intermittent test. The script checks persisted outcomes and screenshots and verifies a fixture-specific selector change. It uses local data and does not send notifications.
