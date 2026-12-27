# Pin the tests a release must cover

A minimum count protects against a short run. It still allows a removed checkout test to be replaced by a second search test. An optional `selectionDigest` requires exactly the reviewed case IDs on the reviewed target. You can change the app build, worker count, test order and shard sizes without updating the digest.

## Save a passing baseline

First review a complete [fleet run](FLEET.md) on the target you want to protect. Use the combined run for portable CI jobs. Run this command from the Relay checkout.

```sh
pnpm --silent e2e:fleet selection --run ./reviewed-run --out ./selection.json
```

Relay checks the original plan, receipts and reports again. A missing, late, failed, duplicated or invalid result blocks export. The command never loads the project or runs application actions. Omit `--out` to print just the target, count and digest. An offline rehearsal has a separate target and cannot authorize a desktop release.

The new owner-only file contains a version, the target name, sorted case hashes and the digest. Each case hash matches the text after `case-` in Relay's JUnit output. The file excludes test names, source paths and screenshots. Store it with your reviewed CI configuration. A digest checks consistency, so protect the baseline and suite from unauthorized changes.

## Require the selection before dispatch

Copy the printed `selectionDigest` string into the [suite file](SUITE.md) alongside `minimumTests`. Keep the same suite on every host. For a one-time plan without a suite file, use the reviewed digest directly.

```sh
DIGEST=$(node -p 'require("./selection.json").selectionDigest')
pnpm e2e:fleet plan --run ./release-plan --project "$PROJECT" --target macOS \
  --artifact "$ARTIFACT" --trust-project --selection-digest "$DIGEST"
```

Discovery loads trusted project code. If the target or case IDs differ, planning stops before publishing any worker assignments. The same check applies to shared and portable plans. It covers runnable test identities. Review edits to test bodies, assertions, setup and dependencies separately because those changes can preserve every ID.

## Review a proposed change

Create a candidate plan in a fresh, isolated directory using the new project and explicit workload settings. Keep that directory away from scheduled workers. Compare it with the saved baseline before running any tests.

```sh
pnpm e2e:fleet plan --run ./candidate --project "$PROJECT" --target macOS \
  --artifact "$ARTIFACT" --trust-project
pnpm --silent e2e:fleet selection --run ./candidate --compare ./selection.json
```

The comparison reports both targets and counts plus the hashes added and removed. Exit **0** means the selection matches. Exit **1** means it changed. Exit **3** indicates invalid inputs or an error. A match covers the plan only. Use `fleet report` or `fleet collect` to check execution.

For an intentional change, review the affected cases, run the candidate separately and export a new file from its verified passing results. Replace the reviewed suite digest through your normal approval process. Regenerate configured LaunchAgents after changing suite settings.
