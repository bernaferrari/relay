# Run E2E on your own Macs

Use one E2E project and one [suite file](SUITE.md) as you add hardware. A shard is a batch of tests that runs on one desktop. Each Mac runs one E2E worker. Only the complete report decides whether the suite passed.

| What you have                    | How to run                                                                         | What happens when a Mac is missing                                      |
| -------------------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| No test hardware                 | Preview the suite or rehearse on a development machine                             | Estimates and local fixture results only                                |
| One Mac                          | Run a cycle using a local results directory                                        | A logged-in session must be available                                   |
| Macs with a private network      | [Self-host the coordinator](HOST.md) and start a worker on each Mac                | Reservations expire before launch. Interrupted launches require review. |
| Macs with shared private storage | Run a cycle with a unique slot per Mac                                             | Available workers can pull unclaimed shards                             |
| CI jobs with separate disks      | [Distribute one plan and collect results](#private-ci-without-a-shared-filesystem) | Fixed assignments stay missing and block the gate                       |

Use [history](HISTORY.md) to compare up to 30 runs across these execution modes. Keep rehearsals in a separate directory from the application suite.

## Start without infrastructure

From the checkout with dependencies installed, run `pnpm e2e:monitor` and open the printed local URL. Or create a standalone planning file with `pnpm e2e:monitor --export ./capacity.html`. No project, network service or account is needed. Adjust test count, duration, Mac count, window, batch size, per-shard setup and reserve time. The forecast assumes independent tests of equal length. The one-Mac outage estimate keeps the original partition count.

Select **Save suite** to review the target, minimum test count and UTC offset, then download `suite.json`. A new file uses the modeled test count as its initial minimum. For a pilot you can lower the minimum in the dialog. The downloaded file rounds each time estimate up to whole seconds. Windows repeat across UTC midnight. Worker counts, build paths and trust stay on each host. Saving never installs a job.

Reopen a file with `pnpm e2e:monitor --suite ./suite.json`. The initial test count is the file’s minimum. Adjusting the forecast preserves that minimum until you edit it in the save dialog. With Chromium installed, run `pnpm test:e2e:monitor` to exercise the offline planner and downloads.

These rehearsals use new output directories. Each worker has a separate home, local checkout and build path. The installed E2E runner executes offline assertions. The fixture never launches a target app. Use a real desktop pilot to measure app speed.

```sh
pnpm e2e:rehearse --out ./baseline
pnpm e2e:rehearse --suite ./suite.json --tests 800 --machines 5 --portable --out ./ci-trial
pnpm e2e:rehearse --out ./short-staffed --tests 80 --machines 5 --absent 1 --fault
```

The default is 800 cases and five local processes. The second command exercises the saved batch size, minimum count, time estimate and window with isolated job artifacts. It starts immediately and uses a separate `relay-offline-rehearsal` target. The monitor excludes these timings from desktop estimates. The last command deliberately exits 1 with two failed checks.

Each rehearsal writes `monitor.html`, `results.html`, `junit.xml` and the verified evidence under `run/`. Temporary homes, projects and the non-executable sample build are removed at the end. The local rehearsal caps concurrent processes at 12. For the real scheduler use one logged-in worker per Mac.

## Watch a run

```sh
pnpm e2e:monitor --run ./baseline/run
pnpm e2e:monitor --pool /opt/qa/results
pnpm e2e:monitor --pool /opt/qa/results --suite ./suite.json
pnpm e2e:monitor --run ./short-staffed/run --previous ./baseline/run --export ./review.html
```

The read-only monitor binds to loopback on a random port. Open the printed URL locally and use Ctrl+C to stop. Use `--pool` for the newest scheduled UTC window and its predecessor, or `--run` for a specific plan. The monitor refreshes every four seconds and reads verified results as each shard closes. The first failure in a larger shard can take longer to surface. Use smaller batches for faster feedback. Slot heartbeats update every five seconds. A 20-second gap warns that the worker may have stopped. A stale heartbeat never reassigns a claim.

For a scheduled pool, include `--suite` to follow the current UTC window. If no plan appears within two minutes, the monitor flags the missing plan and keeps watching. A slow discovery can still finish. Check the coordinator before starting another run. The monitor also checks the target, time bounds and minimum test count. A previous window’s passing result cannot stand in for a missing or mismatched plan.

Choose **Use mean** or **Use p95** to substitute measured case times and average per-shard overhead from passing shards. All other planning inputs remain editable. They never reconfigure a run. Keep offline fixture speeds separate from real app measurements. To review groups and verify a correction on the same build, follow the [investigation and repair guide](INVESTIGATE.md). The full report remains the release gate.

## Prepare the project and machines

Run a [worker preflight](PREFLIGHT.md) before trusting the project. Repeat it on each new Mac. Start with a small representative pilot and separate dedicated test users before scheduling a full workload.

- Give each Mac a dedicated, logged-in desktop session with the app's required macOS permissions. Keep unrelated work off that session. Use separate test accounts, isolated profiles and disposable data. A profile reset alone will not undo a purchase or message.
- Provision the same reviewed project, pinned dependencies, local application build and Relay checkout on every machine. Keep their clocks synchronized. For a generated macOS project use the **.app directory** as the artifact. Custom projects must read `process.env.RELAY_FLEET_ARTIFACT` in their target config to actually launch the pinned artifact. Relay verifies local bytes, but cannot attest to a process that custom code starts.
- For multiple Macs using dynamic assignment, use one private shared POSIX filesystem with atomic directory creation and rename. Use the same effective user identity across that share. Only trusted operators and hosts should have write access. A cloud sync folder or an object store can allow duplicate claims. Keep source checkouts and home directories local to each Mac.
- Review the entire project before passing `--trust-project`. Both planning and execution load executable project code with access to the caller's environment. Keep top-level test declarations deterministic and free of side effects. E2E collects them repeatedly. The worker runs a fixed local E2E command. The pool contains no remote commands or shell scripts.
- Avoid arbitrary PR code and production credentials on the pool. The CLI disables E2E telemetry. The app, project and model providers can still make network calls. Use your own network policy and private test services.

## First run

From the Relay checkout, set paths in your shell. The run's parent directory must exist and the run directory must be new. Keep it outside the project and build.

```bash
export PROJECT=/opt/qa/tests
export ARTIFACT=/Applications/Example.app
export RUN=/opt/qa/results/trial-001

pnpm e2e:fleet plan --run "$RUN" --project "$PROJECT" --target macOS \
  --artifact "$ARTIFACT" --trust-project --machines 1 --minutes 180
pnpm e2e:fleet work --run "$RUN" --project "$PROJECT" --target macOS \
  --artifact "$ARTIFACT" --trust-project --slot 1
pnpm e2e:fleet report --run "$RUN"
```

When a release must cover at least 800 tests, add `--minimum-tests 800` to `fleet plan` or set `"minimumTests": 800` in the [suite file](SUITE.md). The default is 1 for a small pilot. Relay counts runnable tests on the selected target, excluding setup. If discovery falls short, planning stops before publishing work. A count alone cannot detect a replacement test with a different ID.

Relay checks the project and build again after discovery, before each shard starts and after it finishes. Keep the build immutable through the entire window. A change detected after an action cannot reverse that action. Investigate a claimed shard before deciding whether to run its tests again.

Run `report` even after a failed worker. Its exit code is the release gate. **0** means every selected test passed with one clean attempt and all shards finished in time. **1** means a completed shard failed a check, exceeded the window or lacked a clean single pass. **3** means the plan or evidence is missing, invalid or incomplete, or the command itself failed. A worker with no work left can exit 0 even while another worker has an unfinished assignment.

## Run a scheduled cycle from one command

From the checkout, invoke this command at the beginning of each three-hour UTC window in a logged-in Mac session. Create the private pool directory first. With one Mac a local directory is sufficient.

```sh
pnpm e2e:cycle --pool /opt/qa/results --project /opt/qa/tests \
  --artifact /Applications/Example.app --trust-project
```

The default target is `macOS`. For five Macs, point all five at the same private pool and add `--machines 5 --slot 1` through `--machines 5 --slot 5`, one command per machine. Slot 1 creates the plan, runs its own share and publishes `index.html`, `junit.xml` and `summary.json` under the UTC window. The other slots wait up to ten minutes for that plan. The coordinator uses the previous window's verified history when present. No cloud service is required. Running this command once does not install a background service.

If any worker may select the build, pass `--elect` on every host in that pool. The first participant coordinates the window even when slot 1 is offline. Each slot joins once, and available Macs continue to pull unclaimed work. A missing Mac reduces capacity. The election directory beside the run records the coordinator and prevents a second election. If that process stops mid-cycle, inspect the plan and use the separate work and report commands below for recovery. A missing heartbeat never authorizes a replacement click.

Use a site scheduler with the UTC expression `0 */3 * * *`. To stagger suites, use separate pools and pass `--offset 15` with `15 */3 * * *`. The offset counts minutes from each UTC boundary. `--period` defaults to 180 minutes. For a rolling interval such as 300 minutes, use the [suite launch agent](SUITE.md) so the clock does not reset at midnight. Wake-up delays and preparing the run count against the budget. A repeated invocation in the same window cannot replace a plan. Use the separate work and report commands for recovery. Cap hung jobs at the supervisor as well.

Keep the project outside the pool. If the app needs an account, provision a dedicated test user per worker and assert the account and workspace before any write. Interactive sign-in prompts cannot be assumed to succeed unattended. The generated embedded driver uses a temporary directory by default. For app versions that support Chromium profiles, an operator can explicitly edit the trusted config to use `desktop({ profileName: "qa" })` with the embedded driver. Run a separate sign-in setup test once on each host. A named profile stays in the user's private `~/.relay/profiles` directory, scoped by bundle ID and name and locked during use. Sign out, expire and rotate it like any other test account. Never transfer profiles to the pool. A named profile reuses state between cases, so check the starting state and reset test data on the test service.

## Private CI without a shared filesystem

Use this mode with an existing CI artifact service or a private file transfer. Each worker needs a local checkout, the reviewed suite, pinned dependencies, the exact app build and a dedicated desktop session. No machine needs a network mount. The planning job needs the project, app bytes and runner. The final reporting job needs only the Relay checkout with its dependencies and the returned evidence.

Try the complete flow locally. These commands need no application or account.

```sh
pnpm e2e:rehearse --out ./isolated --portable
pnpm e2e:rehearse --out ./missing --portable --machines 3 --tests 30 --absent 1
```

The second command intentionally returns 3. It has only 20 of 30 cases. In both runs inspect the generated HTML, JUnit XML and separate `job-N` directories.

### 1. Make a plan

Start one planning job per build or UTC window. Set `PROJECT` and `ARTIFACT` on each host. Use the [suite file](SUITE.md) for target, batch size, period and estimated test duration. Your CI scheduler chooses when to start the plan. Supply `--previous` with the path to a prior collected run to use verified timings.

```sh
pnpm --silent e2e:fleet plan --portable --suite ./suite.json --machines 5 \
  --project "$PROJECT" --artifact "$ARTIFACT" --trust-project \
  --run ./selection > ./dispatch.json
```

Pass the returned `digest` as a trusted CI job output. Use the returned `slots` array to start one job per assigned slot. It can be shorter than the number of available machines. Send `selection/plan.json` to every job, including the collector. Keep the original plan and transfer all files as unchanged bytes.

### 2. Run each assignment once

Use fresh private output directories and set `SLOT` and `DIGEST` from the planner. Each Mac receives the same plan. Local app and project paths can differ. This example uses the default macOS target.

```sh
pnpm e2e:fleet work --plan ./selection --digest "$DIGEST" --slot "$SLOT" \
  --project "$PROJECT" --artifact "$ARTIFACT" --target macOS --trust-project \
  --run "./job-$SLOT"
```

Upload the entire `job-N` directory privately even on failure. The worker checks the project, app, runner and inventory. Its report may contain sensitive test data. Keep screenshots, traces, sessions and video on that worker and retain them per your policy. Only output files for the assigned shards travel back to the collector.

Disable CI retries and overlapping invocations for the same assignment. A persistent login keeps local claims under `~/.relay/portable-claims`. Disconnected machines cannot prevent duplicate actions across hosts. A repeated slot is rejected at collection, which cannot undo a side effect. For a workload requiring real-time coordination, use shared storage. If a worker disappears, review actions and reset the test data before deliberately starting a new cycle.

### 3. Collect and gate

Download artifacts into distinct directories. Always run the collector, even if a job failed. Use one `--from` per returned job. Omit missing jobs. The following example collects all five slots into a new destination.

```sh
pnpm e2e:fleet collect --plan ./selection --run ./combined \
  --from ./job-1 --from ./job-2 --from ./job-3 --from ./job-4 --from ./job-5 \
  --html ./results.html --junit ./junit.xml
```

Use the collector exit status for CI. A clean complete run exits 0, a verified failure exits 1 and incomplete or rejected evidence exits 3. Relay rejects duplicate slots, foreign plans, misplaced shards, invalid receipts and duplicate upstream run IDs. A missing result appears as an error in JUnit. Keep trusted job outputs private. The digests detect accidental changes, and cannot authenticate a malicious worker.

The collected directory works with `e2e:monitor`, `e2e:history`, `e2e:investigate` and the reviewed repair workflow. Collection reads a fixed set of files and never launches the application. Supply new output paths when regenerating exports.

## Schedule five Macs with separate CI jobs

Use your existing self-hosted CI scheduler. Configure `0 */3 * * *` in UTC. Give the suite a single concurrency group and skip overlapping executions. Use a unique scheduler run ID as the last path component under the shared pool, for example `RUN=/Volumes/qa/results/$RUN_ID`. Pass exactly that path to every job.

1. In the planning job, run the preceding `plan` command with `--machines 5 --batch 20 --minutes 180 --estimate-seconds 60`. For later runs add `--previous "$LAST_RUN"` to estimate individual test durations from verified passing shards. Estimates include each previous shard's overhead shared across its tests. Set the estimate for unseen tests to a realistic value from a pilot.
2. After planning, fan out the preceding `work` command with `--slot "$SLOT"`, where SLOT ranges from 1 to 5 on separate Mac runners. Preserve successful jobs if another fails. Each login accepts a single fleet worker and each numbered slot admits a single worker. Each worker asks E2E for zero retries. Avoid per-test retry overrides, repeated tests or application-level retries on side effects.
3. Once all workers stop, always run the preceding `report` command. Archive `summary.json` and restricted shard reports. A site scheduler must enforce an outer timeout on hung processes. The worker passes the remaining budget to E2E, stops taking new shards after expiry and rejects late results.

For 800 independent tests in 180 minutes the theoretical ceiling is 13.5 seconds per case on one Mac, 67.5 on five. At 60 seconds per case and 20 per shard, 40 equally sized shards take about 160 minutes on five Macs. This leaves 20 minutes for planning, app launches, hashing, setup, teardown, scheduling and timing variance. Serial groups remain together. The forecast uses longest-estimated-shard first, and reports negative headroom if this arrangement is too slow. Larger batches reduce launch overhead and increase the impact of losing a worker. Use the forecast as a planning aid. Measure a representative UI suite before setting a release deadline.

## Inspect and recover

- Run `report` at any time. It rebuilds `summary.json` from the frozen plan and receipts, including failed cases, the ten slowest cases, each shard's slot and the path to its report. The upstream `shard-N/report.json` contains detailed results. Screenshots, session files, traces and video stay under the worker's project in the reported `.relay/fleet-*` directory. Protect both locations like test logs and set a retention policy.
- Each new shard gets a durable directory claim. If a worker fails, any other free slot can continue **unclaimed** shards. Restarting a worker skips all claimed shards, including failed and unfinished ones. There is no automatic lease expiration. Reassigning an unconfirmed click could submit a second payment or message.
- A hard kill can leave `~/.relay/desktop-worker.lock` or `$RUN/slot-N`. Stop the affected jobs and check `worker.json`, the original Mac's process list, E2E children and app state. After confirming the worker and child processes have stopped, move just the stale lock directories aside. Leave `shard-N` intact. Review unfinished actions and reset test data before scheduling an intentional fresh run. Never clear claims to force a pass.
- The project fingerprint excludes `.git`, `node_modules`, `.e2e`, `.relay` and `.DS_Store`. Keep code and inputs outside those locations. Pin dependencies with a frozen lockfile. Files and internal symlinks of the application artifact are hashed. External symlinks are rejected. Hashes catch drift across trusted workers. Anyone with write access to the pool can replace both reports and hashes.

## Review a run offline

Write a searchable HTML snapshot to a new path. The command keeps the same exit codes as the JSON report and refuses to replace an existing HTML file.

```sh
pnpm e2e:fleet report --run "$RUN" --html "$RUN/review.html" --junit "$RUN/review.xml"
```

Open the file locally. The top section shows time used and assigned work reported by each Mac. Choose **Review** to find unclean attempts or **Missing** for unverified cases. Expand a row for its attempt timeline, action types, timings and source lines when available. Missing cases use an abbreviated ID because the plan does not include titles. Export to a new filename for a later snapshot.

The HTML includes test titles and source basenames. It omits raw labels, input text, code, assertion values, error messages, logs and screenshots. Keep sensitive values out of test titles and filenames. All styling and search logic are local. A separate, restricted JSON report holds the detailed evidence.

## Offline qualification

```sh
RELAY_FLEET_SCALE_TEST=1 node --import tsx --test packages/e2e/src/fleet.test.ts
```

This runs 800 engine-free test cases using the installed E2E CLI with five isolated worker homes on one computer. It also exercises drift detection, duplicate prevention, rejection of changed results and failure reporting. It does not measure app performance or physical Mac throughput.

## Keep free space for evidence

Set `RELAY_FLEET_MIN_FREE_MIB` in each worker’s environment to require a minimum amount of available disk space. For example, this worker needs at least 10 GiB on both the local evidence volume and the receipt destination.

```sh
RELAY_FLEET_MIN_FREE_MIB=10240 pnpm e2e:fleet work --run "$RUN" \
  --project "$PROJECT" --artifact "$ARTIFACT" --target macOS --slot 1 --trust-project
```

Use a positive whole number of MiB. Leave the variable unset to disable the check. The setting follows the worker through `e2e:suite run` and `e2e:cycle`. Setting it when generating a [LaunchAgent](SUITE.md#optional-macos-launchagent) saves the threshold in that Mac’s plist. Regenerate the plist to change the saved value.

Relay checks the space available to the worker at startup and before each new claim. It checks the project’s `.relay` volume and the shared run or portable job directory. A low or unreadable volume stops the worker with exit code 3. Prior receipts remain available for reporting. Other shared workers can still claim pending shards. A portable assignment already claimed by that login stays claimed.

Choose the threshold using the largest expected shard, concurrent writes and room for reports. The check reserves no bytes, never interrupts an active shard and never deletes evidence. Continue monitoring storage and archive evidence according to your retention policy.
