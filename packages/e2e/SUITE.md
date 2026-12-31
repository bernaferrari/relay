# A desktop suite for one Mac or several

Keep the workload in a small JSON file and supply machine paths at launch. Start with the Relay checkout and installed dependencies. The preview below needs no worker, application, service, account or project.

In Relay, open an imported project under **Tests** and choose **Plan suite**. Select the target, review the timings and download `suite.json`. The planner counts runnable cases from the last discovery, excludes setup steps and blocks export when the target has skipped entries. Refresh the project after changes. You can model zero Macs and still save the file. Downloading does not schedule a job.

To create the file without a project, open `pnpm e2e:monitor`, set the estimates and choose **Save suite**. Save the download as `./suite.json` and skip the `init` command. Review the minimum count before a pilot. The visual planner proposes the number of tests you modeled, while the CLI starter permits a single test.

```sh
pnpm e2e:suite preview --machines 0
pnpm e2e:suite init --out ./suite.json
pnpm e2e:suite preview --suite ./suite.json --tests 800 --machines 1
pnpm e2e:suite preview --suite ./suite.json --tests 800 --machines 5
```

The initial settings estimate 60 seconds per case, 20 seconds of setup per shard and 10 minutes of reserve. With five Macs and 800 independent tests the estimate is 172 minutes 40 seconds including reserve. With one of those Macs unavailable at the start it rises to 213 minutes 20 seconds. In a shared pool, `minimumWithOneUnavailable` models a missing worker after Relay divides the tests into shards. With these settings, six Macs with one offline take an estimated 184 minutes. Seven with one offline fit the window. The estimate assumes the other workers can claim all the work. Relay never reassigns a shard that a disconnected worker already claimed. Replace these assumptions with timings from a real pilot. Use the [interactive planner](FLEET.md#start-without-infrastructure) to compare configurations. Zero workers produces an empty time estimate and a minimum worker count.

## What travels with the suite

```json
{
  "version": 1,
  "target": "macOS",
  "periodMinutes": 180,
  "offsetMinutes": 0,
  "batch": 20,
  "minimumTests": 1,
  "estimateSeconds": 60,
  "overheadSeconds": 20,
  "reserveMinutes": 10
}
```

Only `version` is required. Missing settings use the values shown. Choose 5 to 1440 minutes. Windows are measured from the Unix epoch plus the UTC offset. A 300-minute period starts every five hours, even across midnight. The preview lists starts for the indicated UTC date. Use the generated launch agent for this cadence. An hourly cron expression with a step of five resets at midnight. The default reserve is capped at a quarter of short periods. The overhead and reserve affect only preview. When running, the scheduler uses measured case timings when available and `estimateSeconds` for unseen cases.

Keep the same reviewed file on every worker. Host paths, worker count, account credentials, commands and trust flags do not belong in the suite. Use a separate private pool per suite. The preview estimates an arbitrary test count. Running collects the actual selected tests in the project.

For a release that requires at least 800 cases, set `"minimumTests": 800` in the suite or pass `--minimum-tests 800` to `e2e:cycle`. Preview shows whether the supplied count meets this floor in `meetsMinimum`. The `fits` field describes time and capacity. If discovery selects fewer than 800 cases, the planner stops before dispatch and the other workers report the planning failure.

By default, **Plan suite** also saves a `selectionDigest` for the selected target and its current case IDs. This detects a replacement even when the count stays at 800. Turning off the exact selection leaves only the minimum count. The project inventory can include tests you have never run. For a release baseline, [export the selection from a verified passing run](SELECTION.md). Review changes to assertions and test code separately because their IDs can stay the same.

For private CI jobs that only exchange artifacts, use the same file with [portable planning and collection](FLEET.md#private-ci-without-a-shared-filesystem). A shared folder is optional.

## Execute one cycle

Use [preflight](PREFLIGHT.md) on the logged-in Mac. Prepare a dedicated test account and an existing results directory outside the project and app. Review the source before passing `--trust-project`. Test code can operate the desktop, access credentials and change application data. Use a private test environment.

```sh
pnpm e2e:suite run --suite ./suite.json --pool /opt/qa/results \
  --project /opt/qa/tests --artifact /Applications/Example.app --trust-project
```

A single call runs the current UTC window once. A late start only gets the remaining time. For five Macs, switch to the same private shared POSIX pool and add `--machines 5 --slot 1` through `--machines 5 --slot 5` on the corresponding hosts. The first arrival coordinates. Every Mac needs the same reviewed project and build, even if their absolute paths differ. Keep project directories and user homes local. See [fleet setup and recovery](FLEET.md) for the storage requirements and handling unfinished work.

The first worker reserves the UTC window in `.relay-windows` inside the pool. Other workers check the schedule, worker count, coordinator mode, target, batch size, minimum count, selection digest and timing estimate before joining. Each slot can enter once. Workers wait for the coordinator to publish the plan digest and verify it before executing. Keep the reservation and election directories in place. To resize the fleet or change the schedule, update every host and start at the first new UTC boundary at or after the previous window ends. Overlapping starts are rejected even if the earlier cycle finished quickly.

In private CI, schedule one such invocation per worker at each UTC time printed by preview. For release decisions use the coordinator's report or `pnpm e2e:fleet report --run DIR`. A single worker's success covers its own work. Avoid CI retries for transactions and messages.

## Check every expected run

After the first window closes, run an [audit](AUDIT.md) from a separate job with read access to the pool. Start with `--windows 1` for a pilot. Eight closed windows cover a day at the default interval.

```sh
pnpm --silent e2e:audit --pool /opt/qa/results --suite ./suite.json --windows 8
```

Keep coordinator dispatch records alongside the evidence. A missing window or an old run without a matching dispatch leaves the audit incomplete. Use the monitor to inspect a window in progress.

## Optional macOS LaunchAgent

Generate a review file on each Mac after a successful manual trial. Use the same machine and slot settings as for a manual cycle.

```sh
pnpm e2e:suite launchd --suite ./suite.json --pool /opt/qa/results \
  --project /opt/qa/tests --artifact /Applications/Example.app \
  --trust-project --out ./worker.plist
plutil -lint ./worker.plist
plutil -p ./worker.plist
```

To [check free disk space before each claim](FLEET.md#keep-free-space-for-evidence), set `RELAY_FLEET_MIN_FREE_MIB` to a positive integer when generating the file. The generator saves the threshold for this worker. Regenerate the file to change or remove it.

This creates an owner-only file and prints the job label. Nothing is installed or scheduled. The generator refuses to overwrite files or write into LaunchAgents or LaunchDaemons folders. Keep the review file outside the source, build and pool. The agent contains host paths and explicit permission to run the project, so control access to that checkout.

When deployed by an operator, the Aqua user agent checks the UTC clock once a minute and starts a cycle only during the first two minutes of its window. A missed window stays missed. Duplicate checks cannot repeat claimed work. The agent uses the local Node executable and Relay checkout directly. The Mac needs an unlocked desktop and the correct permissions. Changes to suite settings require review and regeneration. Recreate the file if you move the checkout or change Node, slot, pool or project paths. The fingerprint guards suite settings. The project itself must remain trusted. Follow the [live monitor](FLEET.md#watch-a-run) to inspect work.
