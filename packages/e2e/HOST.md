# Self-host Relay on your Macs

The coordinator accepts reviewed E2E plans and assigns batches of tests to workers over a private network. Each Mac has its own checkout, build and evidence directory. SQLite on one coordinator works for multiple Macs. Use [PostgreSQL and a shared journal](HOST-STORAGE.md) for coordinator failover. No cloud account or shared filesystem is required. For a private VM with Cloud SQL, use the [Google Cloud deployment guide](HOST-GOOGLE-CLOUD.md).

For a browser dashboard, follow [Host Fleet on the web](HOST-WEB.md). It works on one machine and supports team access through multiple OpenID Connect providers.

See the [operations guide](deploy/operations/README.md) to rehearse worker failures and gate releases from private CI.

## Try it on one computer

Use Node 24 or newer, the pnpm version in the root package and a checkout with `pnpm install --frozen-lockfile` completed. Run these commands from the repository root. Choose new output directories for each run.

```sh
pnpm e2e:host:rehearse --tests 800 --machines 5 --out ./coordinator-demo
open ./coordinator-demo/run/index.html
```

The rehearsal starts a temporary coordinator and five worker processes with independent homes, runs the upstream E2E engine and checks every reported result. It removes temporary credentials on exit. To see a blocked release with one open investigation, use `--tests 10 --machines 2 --fault` and another output directory. The expected exit code is 1. These are offline assertions. Use real desktop timings to size the fleet.

## Manage the fleet in Relay

Open **Devices → Fleet** or search for **Fleet** in the command palette. Before connecting, try **Capacity** with your test count, timing, target and number of Macs. Downloading `suite.json` gives you a workload for review. The file contains no host paths or credentials and does not start a schedule. To lock the reviewed selection, use the scheduler on the saved E2E project.

To exercise operator actions on one Mac, run this from the repository root.

```sh
pnpm e2e:host:rehearse --tests 20 --machines 2 --fault --monitor
```

Keep the terminal open. For browser access, run a printed `pnpm fleet:web` command and open the URL. For desktop access, quit an existing Relay Desktop preview and use a printed desktop command in another terminal. The command builds the app, uses a separate local service and points it at a temporary viewer or operator file. In **Investigations**, inspect the deliberate failure and assign an owner. In **Workers**, pause a worker and enable it again. The rehearsal restarts enabled workers for you. Quit the preview and press Ctrl+C in the rehearsal terminal. The trial deletes its temporary credentials. With `--fault`, exit code 1 is expected. To keep the private report, supply `--out` with a new directory.

For a permanent coordinator, set one of the following variables on the **local Relay server** before starting it. If Desktop starts its own server, launch Desktop with the variable set. A server already running at the selected URL keeps its original environment.

```sh
env -u RELAY_FLEET_OPERATOR RELAY_FLEET_VIEWER="$HOME/relay-host/viewer.json" pnpm --filter @relay/desktop preview
# For a trusted operator, use this command instead.
env -u RELAY_FLEET_VIEWER RELAY_FLEET_OPERATOR="$HOME/relay-host/operator.json" pnpm --filter @relay/desktop preview
```

Use an absolute path to a private regular file with mode 0600. Only a human administrator using the trusted local service can access this page's fleet data. The scope defaults to organization `local` and project `default`. To change that scope set `RELAY_FLEET_ORGANIZATION_ID` and `RELAY_FLEET_PROJECT_ID` on the local server. The server reads the file and checks the coordinator role. The renderer receives public labels and summaries. Keep test values, personal identifiers and secrets out of labels.

- **Runs** shows progress, missing results, batch failures and related investigations. Operators can inspect recent activity and cancel active runs.
- **Workers** shows the current assignment, build mismatches and contested resources. Pause finishes the current assignment. Enable permits work again. Restart a stopped worker process separately. Release a hold only after inspecting the desktop and any shared devices.
- **Investigations** groups failures and suggests a next step. Operators can assign an owner and confirm resolution after a verified recovery.
- **Capacity** compares the plan with a compatible set of workers for one target. The count excludes offline, paused, busy, held and mismatched workers, including resources held by workers on other targets. An idle Mac sharing a phone with another idle Mac cannot double the available capacity.

The live page refreshes about every five seconds. A connection error or a snapshot older than twenty seconds disables mutations. The coordinator also checks the selected work again before applying a change.

## Check capacity before a scheduled run

```sh
pnpm e2e:host doctor --config "$HOME/relay-host/viewer.json" --suite ./suite.json --machines 5
```

This read-only estimate uses the same model as **Capacity**. Exit 0 means the configured minimum test count is estimated to fit the window with an available group. Exit 3 means it does not fit, including no workers. Exit 2 means the check failed. Look at `fitsWithOneOffline`, `unavailable`, `shared` and `queuedTests` before scheduling. The model keeps the planned number of batches when a worker disappears. It chooses a feasible group by preferring Macs with fewer resource conflicts. Another grouping may fit more workers. It assumes equal test duration, no serial dependencies and no competing work. It reserves nothing. The coordinator verifies the build and project at dispatch. Use the verified report for release decisions.

At the default settings, 800 tests at 60 seconds each on five independent Macs make 40 batches of 20. Setup takes 20 seconds per batch and the reserve is 10 minutes. Estimated time is 2 h 52 min 40 s, leaving 7 min 20 s. Losing a Mac after planning pushes the estimate to 3 h 33 min 20 s. Changing the batch size can change how many workers you need.

### Follow a run already in progress

In **Runs**, select a live run to see its estimated finish in UTC, the number of tests with measured durations and how much time remains after the reserve. The same estimates appear under `activeRuns` in the doctor output. The preflight exit code still describes a new run at the configured suite minimum.

The forecast uses the submitted batches, elapsed time since each reservation, project and build compatibility, worker availability and shared resources. It evaluates each run separately. A busy Mac on another run counts as unavailable. An idle Mac may become busy before dispatch. A draining Mac can finish its current batch. A batch that outlasts its estimate keeps the run at risk until a receipt arrives. A waiting run has no finish estimate. A positive `additionalSlots` gives the number of independent, compatible workers needed to preserve the reserve. A null value means the planned concurrency or the size of a batch prevents that recovery. Consider a longer window or smaller batches next time.

## Run a desktop test through the coordinator

Use an unlocked graphical Mac for the [local Electron sign-in example](examples/desktop-lab/README.md). The example simulates a test phone and checks a valid and an invalid challenge. It needs no external accounts or devices.

Start the coordinator in one terminal. Keep its private directory outside your checkout, build, worker directories and version control.

```sh
host="$HOME/relay-host"
pnpm e2e:host init --dir "$host" --target desktop
pnpm e2e:host serve --config "$host/server.json"
```

In a second terminal, create the plan, submit it, run a worker and verify the release result. The worker exits when no eligible work remains.

```sh
host="$HOME/relay-host"
project="$PWD/packages/e2e/examples/desktop-lab"
build="$project/main.cjs"
pnpm e2e:fleet plan --project "$project" --artifact "$build" --target desktop \
  --machines 1 --minutes 10 --batch 1 --minimum-tests 2 --estimate-seconds 15 \
  --run "$host/plan" --trust-project
pnpm e2e:host submit --config "$host/operator.json" --job smoke-1 --plan "$host/plan"
pnpm e2e:host work --config "$host/mac-1.json" --project "$project" --artifact "$build" \
  --target desktop --out "$host/receipts" --trust-project
pnpm e2e:host report --config "$host/operator.json" --job smoke-1 --wait --out "$host/results"
open "$host/results/index.html"
```

For a live dashboard, run `pnpm e2e:host monitor --config "$HOME/relay-host/viewer.json"` in another terminal and open the printed local URL. Keep that terminal open. The dashboard shows worker status, resource conflicts, build mismatches, holds and recent investigations. It has no mutation controls. Operator commands run separately. Use `status --config … --job smoke-1` to inspect older runs.

## Add Macs

1. Create a new deployment with `pnpm e2e:host init --dir "$HOME/relay-fleet" --workers 5 --target macOS --url https://relay.example.test`. Use your private HTTPS origin and your actual E2E target name. Repeat `--target` for more targets. Configure the network and [storage](HOST-STORAGE.md) before serving.
2. Run `serve` on the coordinator. It listens on loopback port 8790 by default. Terminate HTTPS on a reverse proxy on that machine. Forward the authorization header and allow JSON request bodies up to 44 MiB. Disable request body and authorization logging, redirects and automatic POST retries. Keep this endpoint on a trusted network. Use `GET /health` to check database access and enrollment.
3. Keep `server.json` on the coordinator. Give the scheduler and trusted CI the operator credential. Give observers `viewer.json`. Transfer only the corresponding `mac-N.json` to each worker via your secret manager. Use owner-only files (0600) and directories (0700). Use public labels for jobs, workers, resources and owners. Never put personal data, numbers, passwords or account details in labels.
4. Before the first start, edit the workers in the private server configuration. Limit each worker's `targets` to the installed engines. For a shared account, phone or exclusive desktop, add the same public resource name to every worker that uses it, for example `"resources": ["lab-west", "account-1"]`. All listed resources are reserved together for the entire shard. Independent resources can run concurrently. A common resource on all five Macs serializes that work. The [test phone broker](../qa-lab/README.md) handles actual staging challenges and multi-phone reservations separately.
5. On each Mac, install the reviewed project, its pinned E2E version, engines and the same build locally. Resolve config paths relative to the config file and launch the build from `RELAY_FLEET_ARTIFACT`. Planning and discovery execute trusted configuration. Keep them free of app actions. Keep secrets out of source, shell arguments, trace data and reports. Give each GUI worker its own logged-in desktop. Grant only the permissions required by its engine. Synchronize clocks.
6. Start one worker per desktop. Supply the local project, build and receipt paths. Add `--watch` for a persistent worker. Restart it after changing the build or checkout. The coordinator never supplies a command or a path for the worker to execute.

```sh
pnpm e2e:host work --config "$HOME/.config/relay/mac-1.json" \
  --project "$HOME/qa/suite" --artifact "$HOME/builds/Test.app" --target macOS \
  --out "$HOME/qa-receipts" --trust-project --watch
```

The default `--isolation workspace` gives each shard temporary home, cache, config, data and temp directories and an allowlisted environment. Use `RELAY_FLEET_USER_DATA` for apps with their own profile switch. Apps can still access the logged-in desktop, keychain, network and shared filesystem. Use disposable machines or OS accounts when you need a stronger boundary. Choose `--isolation dedicated` only for an intentionally persistent test account. Neither mode isolates individual cases inside a shard. Use `--batch 1` and a suite that resets app and backend state when needed.

## Schedule 800 tests every three hours

Use a reviewed [suite file](SUITE.md). For example, save this as `suite.json` on the planner. Add a reviewed [selection digest](SELECTION.md) to prevent a same-size substitution of cases. The test count is a minimum.

```json
{
  "version": 1,
  "target": "macOS",
  "minimumTests": 800,
  "periodMinutes": 180,
  "batch": 20,
  "estimateSeconds": 60
}
```

```sh
host="$HOME/relay-fleet"
pnpm e2e:suite preview --suite ./suite.json --tests 800 --machines 5
pnpm e2e:host schedule --name desktop --suite ./suite.json --config "$host/operator.json" \
  --project "$HOME/qa/suite" --artifact "$HOME/builds/Test.app" --machines 5 --trust-project
```

Run the planner under supervision. It reads the suite at startup and recomputes the current UTC window on wake. Restart it after reviewing suite changes. For a CI timer use `tick` with the same arguments during the first two minutes of each window. A window has one deterministic run ID, such as `desktop-2026-12-27T03-00Z`. An already submitted matching window stays intact. Missed windows are never backfilled. Start a new plan for an intentional rerun. A manual submission uses the default shared-format plan from `e2e:fleet plan`. Keep portable plans on the [artifact collection path](FLEET.md#private-ci-without-a-shared-filesystem).

Both `schedule` and `tick` learn from up to five recent completed scheduled runs with passing batches. The planner uses the 75th percentile of each case’s verified duration, plus the greater of measured and configured overhead per batch. New cases use `estimateSeconds`. The schedule name, target, project digest, runner and coordinator recovery epoch must match. Build changes can reuse measurements. Failed, incomplete, late, invalidated and rehearsal batches do not contribute. An explicit `--previous` report overrides rolling history and includes its measured overhead in each test.

Relay freezes estimates and the reserve in the plan, preserves E2E’s serial groups and selection, and dispatches the longest estimated batches first. Later measurements affect future windows only. Keep the planner and coordinator on the same release.

With five independent workers and 800 cases, a three-hour window allows 67.5 seconds per test before overhead. A 60-second average leaves 20 minutes per worker for setup, collection and uneven batches. Four workers have only 54 seconds per test. Measure real execution and plan for outages. Use `--previous` with a verified export for timing estimates.

```sh
pnpm e2e:host audit --config "$host/viewer.json" --name desktop --suite ./suite.json --windows 8
pnpm e2e:host events --config "$host/operator.json" --job "$run"
pnpm e2e:host report --config "$host/operator.json" --job "$run" --wait --out "$archive/$run"
```

Set `run` to the submitted ID and `archive` to an existing private directory. Audit checks 1–56 closed windows against coordinator time and fails on a missing, incomplete or failed run. Events include up to 512 recent transitions globally or per run. This is an operational history. It does not establish the identity of a human using a shared credential.

## Gate a release and review failures

Use the **report** exit code for CI. Exit 0 requires a complete clean pass. Exit 1 means verified failing results, 3 means incomplete, and 2 means a command or verification error. Worker exit codes describe the worker process. The operator downloads reports, verifies the plan, selection and receipts and checks the live verdict again before publishing a private directory. It contains `index.html`, `junit.xml`, `summary.json`, `findings.json`, `host.json`, the plan and raw shard reports. A later duplicate execution can invalidate an earlier snapshot. Check current status before a delayed release.

Results and plans are sensitive. Restrict access to the database, backup files, workers and exports. Captures remain on the worker. Each uploaded report is limited to 32 MiB and each plan to 8 MiB. Use smaller batches if reports grow large.

Investigations group verified failures within a project digest and target. Relay displays up to 100 prioritized groups. It uses structured symptoms, mixed attempts and the four most recent clean runs for the same project digest and target. A regression suggestion requires coverage of the affected cases on a different build. A same-build pass can suggest a flake. Setup, cleanup, locator and infrastructure problems have distinct next steps. These are hypotheses for review. Follow the evidence to the run, batch, step and source line when available. Reopened or widespread failures receive higher priority. A later clean run must include every affected test before an operator can mark the group resolved. Same-build recovery is flagged as a possible flake. An identical failure reopens the group. Use the latest job ID and incident ID from the dashboard. A stale review is rejected.

```sh
pnpm e2e:host review --config "$host/operator.json" --incident "$id" --job "$latest" \
  --owner desktop-team --decision assign
```

Use `--decision resolve` after checking the recovery evidence. A passing rerun never changes the original release verdict.

## Stop, recover and maintain the fleet

- `drain --worker mac-1` lets the current assignment finish and prevents new work. After `enable --worker mac-1`, restart the worker. Use `--config "$host/operator.json"` for these operations and for `cancel --job "$run"`.
- Workers renew a 45-second lease every 10 seconds. During a brief transport outage a worker can retry a poll, renewal or identical result within its safety limits. It never repeats the launch request. A local watchdog uses wall and monotonic time to stop the process group before the lease expires. After the runner exits, the worker checks for remaining helpers in the group before releasing the desktop. Detached processes and remote side effects still require inspection. A reservation lost before authorization returns to the queue. An interrupted launch, ambiguous result or failed cleanup holds the worker and its resources. Check the app, any remaining processes, backend side effects and local evidence before acknowledging. If a crash or an unconfirmed process exit left a local lock at `~/.relay/desktop-worker.lock`, inspect `worker.json` and confirm the process and its children have stopped before moving the stale lock aside. An acknowledgement keeps the worker drained and leaves the original verdict unchanged.
- Use the following command only after verification. For a restored hold, also pass `--recovery-id` with the current value from status. Then explicitly enable the worker and restart it.

```sh
pnpm e2e:host acknowledge --config "$host/operator.json" --worker mac-1 \
  --job "$run" --index 1 --confirm-stopped
```

To add workers, change resource mappings or rotate credentials, stop planners, close live runs, clear inspected holds, then stop workers and all coordinators. Back up the journal. Prepare the new private server configuration and matching client files. Run `pnpm e2e:host reconfigure --config "$host/server.json" --confirm-offline`. It refuses live work and starts all configured workers drained. Replicas with outdated credentials or resource definitions fail the enrollment check. Restart servers, enable reviewed workers and restart the fleet. See [backup, migration and recovery](HOST-STORAGE.md) before replacing a database. Restores reject submissions created before recovery and require a fresh scheduling window.

For storage maintenance, export results and back up the database first. Pause work while pruning. `pnpm e2e:host prune --config "$host/server.json" --before 2026-01-01` previews one eligible clean job ending before midnight UTC. Adding `--confirm-delete` removes only that job's verified raw reports. Repeat when `more` is true. The journal retains history, receipts and duplicate detection. Archived jobs with `prunedAt` require the separate export for report access. Failed and unresolved evidence needs a separate retention plan.

## Generate macOS service files

```sh
pnpm e2e:host launchd --config "$host/server.json" --label dev.relay.coordinator --out ./server.plist
pnpm e2e:host launchd --config "$host/operator.json" --label dev.relay.scheduler \
  --name desktop --suite ./suite.json --machines 5 --project "$HOME/qa/suite" \
  --artifact "$HOME/builds/Test.app" --trust-project --out ./scheduler.plist
pnpm e2e:host launchd --config "$HOME/.config/relay/mac-1.json" --label dev.relay.worker \
  --project "$HOME/qa/suite" --artifact "$HOME/builds/Test.app" --target macOS \
  --directory "$HOME/qa-receipts" --trust-project --out ./worker.plist
plutil -lint ./server.plist ./scheduler.plist ./worker.plist
```

These commands write review copies outside launchd directories. They never install or load services. Use your normal deployment process after review. A GUI worker requires a logged-in Aqua session. Abnormal exits restart after throttling. A clean drain leaves the worker stopped. The planner checks a digest of the reviewed suite on every startup. Regenerate its file after changing the suite. Regenerate the files after moving the checkout or upgrading Node or tsx.

## Verify changes locally

```sh
pnpm test:e2e:host-browser
RELAY_HOST_TEST_CYCLES=25 pnpm test:e2e:host-endurance
pnpm test:e2e:host-cloud
```

The browser test uses headless Chromium, a temporary Relay server and two local worker processes. It checks assignment, pausing, enabling, viewer permissions and disconnection. The endurance test injects coordinator restarts and lost replies, verifies one invocation per case and separately checks that a lost launch reply holds the worker. The [Google Cloud pilot](HOST-GOOGLE-CLOUD.md) uses local PostgreSQL when available. Check its skip count. These tests run without cloud access or real user accounts.
