# Investigate a desktop run

Run this from the Relay checkout on a Mac with read access to the private pool. A local [fleet cycle](FLEET.md) works too.

```sh
pnpm e2e:investigate --run "$RUN" --previous "$LAST_RUN" --out "./findings.json"
```

Omit `--previous` on a first run. Omit `--out` to print all findings. Exit code 0 means all selected tests passed, 1 means the completed run needs review, and 3 signals incomplete evidence or a command error. Run the command again while workers are active to see new receipts. Each output file must be new.

Relay groups failures by the first failed operation, error code and structured evidence such as the selector, expected value and observed value. Where a selector is unavailable, the key also depends on the source location. A shared signature is a lead. It does not establish a shared product bug. For each case, **new** means the same case passed in the earlier run, **recurring** means the same signature failed, **changed** means a different signature failed, and **unknown** means there is no comparable verified result. The comparison records whether the application build or project changed.

Each finding gives a next step, a shard number, a case ID and a source line or operation number when known. The JSON omits titles, raw messages, selectors, input values and source paths. Use the case ID in the private `shard-N/report.json` to find the full details. Inspect missing claims before considering a repeat. Even an unfinished action may have had a side effect.

## Verify a reviewed change to a missing tap target

Run this procedure only on a trusted, disposable test setup. The repair commands inspect files locally. They do not launch applications, repeat actions, approve changes or modify the original project.

1. Confirm that the control was renamed and the action still makes sense. Choose the corrected role label or test ID. Supply the full case ID from a selector finding. Keep output paths outside both the project and run.

```sh
pnpm e2e:repair propose --run "$RUN" --project "$PROJECT" \
  --case "$CASE_ID" --replacement "Begin" --out "./proposal.json"
```

For a suggestion, use **Inspect test** on a failed selector in Fleet Web. Copy the command for the selected case and plan. Set `RUN` to the verified export, `PROJECT` to the original checkout and `CONTROLS` to a private UTF-8 JSON array of 1–256 controls (64 KiB maximum). Supply only role and name or only test ID, for example `[{"role":"button","name":"Continue"},{"testId":"next"}]`. Keep account data and other personal details out of the list.

```sh
pnpm e2e:repair suggest --run "$RUN" --project "$PROJECT" \
  --case-hash "$CASE_HASH" --plan-digest "$PLAN_DIGEST" \
  --candidates "$CONTROLS" --out ./proposal.json
```

This creates the same proposal format as `propose`. Use one of the two commands. A suggestion needs one close match and preserves the locator type, role and digits. If the answer is ambiguous, review the current controls manually.

2. Review the exact before and after lines in the private proposal file. The label will also be visible in shell history. Never use credentials. Stage the change in a new folder. Relay copies the project with a single line changed and links the original installed dependencies. It excludes previous results, Git metadata and cache directories. Only ordinary project files and directories are supported. The original recording JSON and optional CUA export stay unchanged.

```sh
pnpm e2e:repair stage --run "$RUN" --project "$PROJECT" \
  --proposal "./proposal.json" --out "$CANDIDATE"
```

3. Review the candidate. If it is safe to run the entire selected suite again, reset test data and execute a fresh run on the same build. Choose a new directory for `CHECK`. The following commands run every selected test, including any external writes. A dedicated project for an isolated flow keeps this small.

```sh
pnpm e2e:fleet plan --run "$CHECK" --project "$CANDIDATE" --target macOS \
  --artifact "$ARTIFACT" --trust-project
pnpm e2e:fleet work --run "$CHECK" --project "$CANDIDATE" --target macOS \
  --artifact "$ARTIFACT" --trust-project
pnpm e2e:fleet report --run "$CHECK"
```

4. Check the repaired case independently. A successful verification exits 0. A rejected verification exits 3.

```sh
pnpm e2e:repair verify --run "$RUN" --project "$CANDIDATE" \
  --proposal "./proposal.json" --after "$CHECK"
```

Verification reconstructs the original project digest by restoring just the previous line in memory. It checks the proposed digest, the build, target and test inventory, distinct run and attempt IDs, the action sequence through the changed tap and every generated assertion at its original line. A clean, on-time shard with a single attempt is required. Verification covers the repaired case. Use the separate fleet report for the full suite's release decision. A human reviewer still decides whether the new target matches the intended behavior and whether to merge the change.

The scope is a missing exact role or test ID tap in a Relay-generated macOS test. Assertion edits, text replacement, changed timeouts, ambiguous controls and additional project changes fail verification. The trust and project fingerprint limits in the [fleet guide](FLEET.md) apply. A private pool and a trusted test checkout are required. These checks detect drift and incomplete evidence, and cannot authenticate a malicious worker.

Run `pnpm test:e2e:repair` on a Mac with Accessibility permissions for a local exercise. It opens a disposable Electron fixture, diagnoses a renamed button, stages a proposal, runs the same assertion in a second session and checks that changing the expected result invalidates verification.
