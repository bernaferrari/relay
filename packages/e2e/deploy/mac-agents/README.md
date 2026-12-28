# Pair a Mac, change releases and investigate failures

Start with a [coordinator](../../HOST.md) and [Fleet Web](../../HOST-WEB.md). On a single computer the coordinator can use loopback HTTP and a local database. For separate machines, give the Macs private HTTPS access to the coordinator. The browser talks to the web gateway. Each agent initiates its own connection to the coordinator. The Macs need no inbound port.

## Pair one worker

1. Create a slot such as `mac-1` in the coordinator inventory. Configure its allowed targets and shared resources there. Use the same resource name for the same phone or account anywhere it can be accessed. Pairing changes the credential for an existing slot and preserves those limits.
2. On the Mac, use a dedicated logged-in test account. Install a reviewed Relay checkout with Node 24 and `pnpm install --frozen-lockfile`. Prepare the approved test project, its dependencies and the build. Grant the UI permissions the project needs. Keep receipts and agent files outside the project and build.
3. In **Fleet → Workers**, choose **Pause worker**. Wait for the active batch to finish and the worker to disconnect. Resolve any hold on the actual Mac first. Select **Pair Mac** and **Create pairing code**. This needs the configure permission. The code works once for ten minutes. Issuing another invalidates the old code.
4. Run the enrollment command on that Mac from the Relay checkout. Use the coordinator origin, which may differ from the Fleet website. The following example assumes the code is on the Mac clipboard. Send it through a trusted channel, avoid shared clipboard history and clear the clipboard afterward. A private file redirected to standard input works too.

```sh
umask 077
export COORDINATOR=https://coordinator.example.test
pbpaste | pnpm e2e:host:agent enroll --url "$COORDINATOR" --worker mac-1 \
  --out "$HOME/relay-mac-1.json"
pbcopy </dev/null
```

Enrollment creates a new private file before exchanging the code. A successful exchange retires the old worker credential. If the reply is lost, test the new credential by starting the agent and checking its heartbeat. If necessary, issue a fresh code and use a new output path. A restored coordinator invalidates outstanding codes and paired credentials. Pair those slots again.

## Approve local releases

Save a private file such as `$HOME/agent.json` with mode 0600. Replace every example path and target. A profile names a locally reviewed Relay checkout, project, target, build, receipt directory and isolation setting. Names are visible to Fleet users. Keep paths, credentials and other sensitive details out of names.

```json
{
  "trust": "trusted-project",
  "credential": "/Users/qa/relay-mac-1.json",
  "initial": "stable",
  "profiles": [
    {
      "id": "stable",
      "checkout": "/Users/qa/releases/relay-a",
      "project": "/Users/qa/tests/stable",
      "target": "macOS",
      "artifact": "/Users/qa/builds/Stable.app",
      "directory": "/Users/qa/receipts/stable",
      "isolation": "workspace"
    },
    {
      "id": "candidate",
      "checkout": "/Users/qa/releases/relay-b",
      "project": "/Users/qa/tests/candidate",
      "target": "macOS",
      "artifact": "/Users/qa/builds/Candidate.app",
      "directory": "/Users/qa/receipts/candidate",
      "isolation": "workspace"
    }
  ]
}
```

```sh
pnpm e2e:host:agent start --config "$HOME/agent.json"
```

Run one agent per slot in the logged-in graphical session. For unattended use supervise the same command with a user LaunchAgent and keep its logs private. A workspace resets selected directories. The app can still access the logged-in desktop and keychain. See [worker isolation](../../HOST.md) before trusting any project. Use a separate account or Mac for tests that can interfere with each other.

**Workers** shows the agent heartbeat, current release, pending changes and preflight errors separately from the worker connection. An agent checks in roughly every five seconds. After 45 seconds without a heartbeat the release is stale. Once the release is confirmed, choose **Enable worker** and check that the worker connects with a matching build. Run a small test before increasing the schedule.

To roll out an update, prepare a new, separate checkout and build on each Mac. Approve their profile locally and restart the agent while paused. Choose the new release on one paused worker, confirm it there, enable that worker and inspect a smoke run. Repeat for the others. To roll back, select the previous profile using the same sequence. The web service can select approved names only. Keep approved checkouts under the machine administrator’s control. The agent does not download or execute remote update commands.

## Compare results and review changes

In **Runs**, open a batch, choose **View results** and select **Inspect test**. An investigation can also link to its affected test. A reviewer can inspect attempts, operations, times, failed steps and cleanup. Match the hash to the private JUnit export. Titles, selectors, inputs and raw errors stay out of the timeline.

Choose **Compare** beside an earlier run to see both timelines and timing differences. Relay searches the last 50 runs for up to 16 earlier results from the same target and case. Archived results retain a summary. Mixed attempts or opposite outcomes on an identical project and build suggest a possible flake. A changed build, interrupted execution or a single slow run calls for separate investigation. Timing differences compare matching operations at the same step number. Use the [repair guide](../../INVESTIGATE.md) to suggest a locator, review it, stage it in a separate project and verify it with a fresh run.

## Publish reviewed screenshots, recordings or logs

Media sharing is off by default. Check the contents of every capture in the selected batch before publishing, including screenshots that may contain account data or codes. Use the worker receipt directory containing `plan.json`, the exact checkout that produced its `.relay/fleet-*/results` files and the one-based batch number.

```sh
umask 077
pnpm e2e:host:media --project "$PROJECT" --run "$RECEIPT_DIR" --index 1 \
  --out "$HOME/approved-media" --reviewed
```

The destination parent must exist. Use a private directory outside the project and run. Add `--include-logs` only after reviewing the plain text. Relay verifies receipt and file hashes. It accepts only complete redactions with supported file types and matching metadata. In the pinned runner, default video captures have incomplete redaction and stay on the Mac. The viewer supports eligible MP4 and WebM files, PNG and JPEG screenshots, and plain text logs. Limits are 64 MiB per video, 8 MiB per screenshot, 256 KiB per log and 512 MiB per publication.

For a local gateway use `pnpm fleet:web --operator "$OPERATOR" --media-root "$HOME/approved-media"`. For a separate gateway, transfer only the published files over your private channel to a workspace-specific `mediaRoot`. Preserve the generated filenames and use a service-owned directory with mode 0700 and files with mode 0600. Mount the directory read-only where possible. Never put captures under static website assets. Only accounts with both `investigate` and `media` can retrieve them. The gateway checks that the report is still available and verifies the requested file before serving it. Set a separate retention policy for the copied files. Pruning a report disables access through Fleet and leaves the copies on disk.

Select a step to jump to its capture when timestamps are present. Select a screenshot or recording directly when there is no timestamp. A private report remains the complete record if the timeline reaches 20 attempts, 2,000 steps or 100 attachments.
