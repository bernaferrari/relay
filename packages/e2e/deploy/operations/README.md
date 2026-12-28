# Rehearse Fleet and gate releases

Run the commands from a trusted Relay checkout on macOS or Linux with Node 24 and `pnpm install --frozen-lockfile`. The endurance run works on one computer without a deployment. Once you have [a coordinator and workers](../../HOST.md), the same checkout can check production windows and verify releases from any private CI system.

## Exercise failures before provisioning the lab

Choose a fresh output directory for each run. Start with one cycle. Keep the host awake and on power during longer runs.

```sh
umask 077
mkdir -p "$HOME/relay-checks"
pnpm e2e:host:soak --out "$HOME/relay-checks/smoke" --cycles 1 --windows 2
pnpm e2e:host:soak --out "$HOME/relay-checks/day" --hours 24
pnpm e2e:host:soak --out "$HOME/relay-checks/weekend" --hours 72 --windows 24
```

Each cycle has two phases.

1. **Faults** runs isolated workers and a loopback coordinator. It drops committed replies, reopens the SQLite journal, tests duplicate reruns and kills a worker immediately after launch approval. An ambiguous launch must hold the worker and block the run. A second worker must never silently repeat it.
2. **Windows** drives the scheduler, five logical workers, the queue, receipt validation and the history audit with a virtual clock. Each three-hour window has 800 synthetic cases in 40 batches. The default is eight windows per cycle. Use `--windows 24` for three virtual days.

`--hours` sets the elapsed target. Relay finishes the current cycle before reporting success. `--cycles` runs a fixed number instead. The rehearsal resets temporary data between phases. It measures repeated recovery and scheduling behavior. Use actual app runs on your own hardware to measure desktop throughput, storage growth and service uptime.

Read the atomic checkpoint at `OUT/status.json` while the run proceeds. It includes the current phase, completed cycles, synthetic case count, slowest cycle and the last 24 durations. A stale `running` checkpoint means the run has no confirmed verdict. Treat only `passed` and exit 0 as success. A failed phase, interrupted clock or ten-minute cycle timeout exits 1. Invalid options or output errors exit 2. Ctrl+C or SIGTERM records `cancelled` and exits 130. Run the corresponding test directly for detailed local diagnostics.

```sh
pnpm run test:e2e:host-endurance
RELAY_HOST_TEST_WINDOWS=24 pnpm run test:e2e:host-endurance
pnpm run test:e2e:host-ops
pnpm run check:workflows
```

## Verify one approved run

Save the run ID and plan digest from the trusted planning step alongside the release candidate. Keep this pair independent of the job status being checked. For the [single-Mac example](../../HOST.md#run-a-desktop-test-through-the-coordinator), use the digest from the approved local plan.

```sh
umask 077
host="$HOME/relay-host"
digest="$(node -p 'require(process.argv[1]).digest' "$host/plan/plan.json")"
pnpm e2e:host:ci gate --config "$host/operator.json" --job smoke-1 \
  --digest "$digest" --out "$host/gate-smoke-1" --wait-minutes 15
```

The gate checks the supplied digest before fetching private reports. It excludes Relay's offline rehearsal target, verifies the plan and shard evidence locally and checks the coordinator again before publishing a private export. It never submits or retries tests. A rerun with a new job ID requires its own approval. Recheck the original job before a delayed release with a fresh `--out` directory. The default wait is zero. `--wait-minutes` accepts 0 through 240.

Keep the export under a private parent directory. It contains the [full report](../../HOST.md), including HTML, JUnit, findings and raw evidence. Set an access policy and retention period for these files. The example workflows keep exports on the runner.

## Check missed windows

Give this check only a viewer credential. Use the same public schedule name and [reviewed suite](../../SUITE.md) as the planner. Pin the [selection digest](../../SELECTION.md) in the suite to check the expected tests as well as the count.

```sh
pnpm e2e:host:ci audit --config "$HOME/relay-host/viewer.json" \
  --name desktop --suite ./suite.json --windows 8
```

The audit uses the coordinator clock. Its JSON response lists the last 1 to 56 closed windows with public IDs, counts and statuses, newest first. Eight three-hour windows cover one day. An absent window remains visible even if a newer run passed. For a new deployment start with one closed window. An audit reads status only. A release decision requires the evidence check above.

Both commands print a JSON result. Only exit 0 allows a release or marks the audited interval healthy.

| Exit | Meaning                                   | Action                                                                |
| ---- | ----------------------------------------- | --------------------------------------------------------------------- |
| 0    | Passed                                    | Continue.                                                             |
| 1    | Verified failure or failed audited window | Inspect investigations and the affected batch.                        |
| 2    | Setup, verification or delivery error     | Check credentials, digest, retention, output path and delivery flags. |
| 3    | Incomplete, missing or still active       | Check the planner, worker holds and pending evidence.                 |

If summary or notification delivery fails, exit 2 preserves the underlying verdict in `message.status`. Add `--web https://qa.example.test` to link to [Fleet on the web](../../HOST-WEB.md). Supply only a public HTTPS origin and keep run IDs and suite names free of secrets or personal data.

## Use GitHub Actions on private runners

[Relay Fleet gate](../../../../.github/workflows/relay-fleet.yml) supports manual dispatch and reusable calls. [Relay Fleet health](../../../../.github/workflows/relay-fleet-audit.yml) supports manual dispatch and opt-in scheduled reports. Both produce a native job result, a [job summary](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-commands#adding-a-job-summary) and a failure annotation. Neither workflow checks out the calling revision or uploads evidence.

1. Use a dedicated service account on each trusted runner. Install a reviewed, pinned checkout with dependencies in `/opt/relay` and keep it read-only to jobs. Put Node 24 on the runner's PATH. Test coordinator connectivity from this account.
2. Configure the matching [runner groups](https://docs.github.com/en/actions/how-tos/write-workflows/choose-where-workflows-run/choose-the-runner-for-a-job) and protected environments. Restrict each group to the corresponding workflow on the protected default branch. Never expose these runners to pull requests or untrusted workflows. If this isolation is unavailable, call the CLI from trusted private CI.
3. Create `$HOME/.relay-ci` with mode 0700. Provision regular files with mode 0600 through your secret manager. Use separate accounts and credentials for each role.

| Runner group and environment | Required local files in `.relay-ci`                | When to run                                                                                        |
| ---------------------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `relay-fleet`                | `operator.json` and a private `exports/` directory | Gate a reviewed run. The workflow waits up to 185 minutes.                                         |
| `relay-fleet-audit`          | `viewer.json` and `suite.json`                     | Set the repository variable `RELAY_FLEET_SUITE` to the planner's public name. Test manually first. |

Set `RELAY_FLEET_WEB` to the optional dashboard origin. Set the repository variable `RELAY_FLEET_AUDIT=enabled` to run health checks at minute 17 every three hours UTC. GitHub [scheduled workflows](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule) can be delayed. Keep Relay's planner responsible for the actual test cadence. Disable the variable to stop scheduled checks. Rotate credentials using the [coordinator procedure](../../HOST.md) and replace the runners' private configuration before re-enabling work.

In a protected release workflow, pass the trusted `plan` job outputs to the reusable workflow. Require this check in the job that deploys the build.

```yaml
jobs:
  # The existing plan job outputs the approved run ID and plan digest.
  verify:
    needs: plan
    uses: ./.github/workflows/relay-fleet.yml
    with:
      job: ${{ needs.plan.outputs.job }}
      digest: ${{ needs.plan.outputs.digest }}
  # The deployment job must have needs: verify and run only on success.
```

## Opt in to failure notifications

Choose an approved HTTPS receiver. Save this configuration as a private 0600 file outside the checkout and provision the real endpoint through your secret manager. The optional bearer token belongs to the receiver. Never reuse the Fleet credential.

```json
{
  "format": "json",
  "url": "https://notifications.example.test/relay"
}
```

Add `--notify "$HOME/.relay-ci/notifications.json"` to a CLI check. For GitHub, provision that file on the chosen runner and set the configuration variable `RELAY_FLEET_NOTIFY=enabled` on its protected environment. Leave it unset to disable delivery.

A nonpassing verification sends one POST with a stable `Idempotency-Key`, an eight-second timeout and redirects disabled. The JSON object contains `version`, `mode`, public `label`, `status`, a short `detail` with remediation and an optional dashboard `link`. Use `"format": "text"` for endpoints that accept a single JSON `text` field. Add a `token` field only when the receiver expects bearer authentication. The payload omits test names, reports, raw exceptions, credentials and private paths. Delivery failures appear in the CLI result. Configure independent CI monitoring for runner outages and invalid command lines that prevent verification from starting.
