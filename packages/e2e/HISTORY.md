# Review desktop test history

Run this from the Relay checkout on a single Mac, an analysis machine or a private CI runner. The reader needs only fleet plans, shard owners, upstream reports and receipts. It never loads the project or contacts a worker. Keep one target and suite per pool.

```sh
pnpm --silent e2e:history --pool /opt/qa/results --limit 12 \
  --out ./health.json --html ./health.html

pnpm --silent e2e:history --run ./first/run --run ./second/run \
  --html ./comparison.html
```

Use `--pool` for scheduled UTC windows or repeat `--run` for specific run directories. The limit is 30 runs. Relay orders them by plan creation time. A single run gives a baseline. To try this without additional Macs or credentials, [rehearse locally](FLEET.md#start-without-infrastructure) twice with different output directories. Keep rehearsal timings separate from application results.

Open the HTML locally and filter by finding or case ID. Each row shows the latest shard and a timeline from oldest to newest. The full ID is selectable. Use it in the private shard report or the [investigation workflow](INVESTIGATE.md). The export contains fingerprints and timing data. It omits names, paths, source text, screenshots, user input and error messages. Keep exports private.

## How to interpret the report

- **New failure** means the same case passed on the preceding run and failed on the latest run with unchanged project inputs. A changed application build is flagged. A failure alone does not establish a product regression.
- **Recurring** means the latest case failed at least twice under the latest project fingerprint. Compare the actual causes before merging bug reports.
- **Mixed** means both a pass and a failure occurred for that case on the same project and build as the latest run. Account data, configuration and service availability can differ. Investigate before calling it flaky.
- **Slower** means the latest clean attempt exceeded or matched both thresholds of 1.5 times the prior median and 1 second above it. Relay requires at least three earlier clean attempts on the same project. Build changes remain visible.
- **Dropped** and **added** compare the two most recent selections. A renamed or intentionally omitted case can change the count. **Missing** means a planned case lacks verifiable evidence. **Inconclusive** covers late, retried, blocked, incomplete cleanup, infrastructure or otherwise ambiguous results.

A row can match several findings. Counts must not be added together as a total number of defects. The run table shows counts and elapsed time for each plan. A missing shard leaves the run incomplete and its elapsed duration unknown.

## Estimate capacity

Pilot timings pool complete passing runs with the latest project, application build and selected inventory. Test p50 and p95 use nearest-rank percentiles of individual durations. Shard overhead is elapsed shard time less its test durations, floored at zero. Use these values in seconds in the [capacity planner](FLEET.md#watch-a-run). Leave additional time for planning, changing conditions and serial dependencies. The report has no pilot estimate until at least one matching run passes cleanly.

## Output and exit codes

Both file paths must be new. Without `--out`, the machine-readable report goes to stdout. Exit 0 means the history was computed, even if tests failed or some results are missing. Invalid plans, mixed targets, duplicate creation times, reused upstream run IDs and command errors return 3. Use `pnpm e2e:fleet report --run DIR` to determine whether one run passed.

Relay reads the original evidence on every invocation, ignoring editable summaries. Keep the run directories restricted to trusted operators. Plan and receipt checks detect accidental changes and cannot authenticate hostile workers.
