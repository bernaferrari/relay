# Audit scheduled desktop runs

Use the audit as a CI check on your [scheduled suite](SUITE.md). It counts every expected UTC window, including windows where no worker started. This catches a stopped scheduler even when the last published run passed. For the window still in progress, use the [live monitor](FLEET.md#watch-a-run).

```sh
pnpm --silent e2e:audit --pool /opt/qa/results --suite ./suite.json \
  --windows 8 --html ./audit.html > ./audit.json
```

With a three-hour schedule, eight closed windows cover one day. The default is eight. Choose 1–128 with `--windows`. Start with one when your first pilot window closes. A window ending exactly at the audit time is included. An empty pool produces a missing result for every expected window.

Run this check from a separate CI job with read access to the pool. Keep output paths outside the pool. Relay writes redacted JSON to standard output and optionally creates a new owner-only HTML file. Preserve the command exit code when collecting the report. Use a unique output directory per job.

| Exit | Status       | Meaning                                                                                                                                      |
| ---- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | `healthy`    | Every required window has verified passing checks that finished on time.                                                                     |
| 1    | `failed`     | All required reports are available. At least one window has failed checks, an infrastructure error or a late result.                         |
| 3    | `incomplete` | A required run is missing, unconfirmed, incomplete or invalid. Input and output errors also exit 3 and write a diagnostic to standard error. |

Missing or invalid evidence takes precedence over completed failures. The JSON lists both, newest first. Each row gives the start and deadline, planned test count when known, number of tests with verified reports, clean checks and issue codes. An execution ID reused across windows invalidates both claims. A missing Mac can reduce capacity while the other workers still finish every test. The audit evaluates the completed work.

## Recheck a historical period

```sh
pnpm --silent e2e:audit --pool /opt/qa/results --suite ./suite.json \
  --windows 8 --as-of 2026-12-27T00:00:00Z
```

Supply a UTC timestamp with seconds and an optional three-digit millisecond fraction. The timestamp fixes which windows are expected. Relay verifies the retained evidence at the time of inspection. It cannot reconstruct deleted files or prove when a report first appeared. Omit `--as-of` in a current health check.

Use the suite file and Relay runner version active during the period. Audit each configuration separately if the schedule, target, required count or [reviewed case list](SELECTION.md) changed. Keep every expected run and its matching `.election/planner/dispatch.json` through the audit period. A missing coordinator decision blocks the gate, including for older runs that predate this record.

## Investigate a gap

- **Missing** means neither the UTC run directory nor its election exists. Check the scheduler, desktop sessions, pool mount and evidence retention.
- **Incomplete** includes planning errors, a mismatched dispatch, missing or duplicated reports, abandoned claims and selection changes. Check the coordinator log and inspect the original worker before repeating any action.
- **Failed** includes late completions and failed test or setup evidence. Open the run report and follow the [investigation guide](INVESTIGATE.md).

The audit never launches apps, loads project code, rewrites summaries or reassigns work. It reads original shared-pool evidence, checks the plan against the coordinator decision and applies the suite’s current minimum and optional selection digest. The exports omit paths, case IDs, titles, targets and raw errors. Use [fleet report](FLEET.md) for an individual release build or portable CI job. A healthy schedule alone cannot establish which build to ship.
