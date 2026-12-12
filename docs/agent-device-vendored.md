# Vendored `agent-device`

Relay pins the `vendor/agent-device` submodule to upstream
[`1a22820`](https://github.com/callstack/agent-device/commit/1a22820a532e81fc1e9a5dd3e62c1e30ed444630)
(`0.22.2-dev`). The numbered patches in `patches/agent-device/` carry Relay's changes.

## Installing the fork

```bash
pnpm agent-device:install
pnpm agent-device:build
```

The installer checks the pin, applies the patches in order, installs the locked dependencies and
syncs the snapshot helper into `packages/core/android-helpers/`. It accepts a clean checkout or
any prefix of the series and refuses unknown changes to patch-touched paths. The submodule stays
dirty by design. Commit changes to the patch series in Relay. Build directly from that source
without editing installed or compiled files.

The fork retains verified physical iOS field paste/copy, orientation-correct iPad screenshots,
element-relative selector taps, scoped runner artifact cleanup, and serialization of local daemon
acquisition. Adopted iOS listener commands use the lease’s private `runnerToken` and require
the runner’s authentication response marker; tokenless older runners are not adopted.
Updates keep upstream's daemon ownership and command trait declarations authoritative.

Starting with 0.22, the SDK attaches to an existing daemon by default. Relay's local client opts into
upstream's lazy CLI transport through `{ ensureLocalDaemon: true }` in the second argument to
`createAgentDeviceClient`. Session cleanup uses the default so it cannot start a daemon on shutdown.

## Updating the fork

1. Fetch upstream in a disposable clone. Compare the installed tree with the current pin plus every
   patch before moving the submodule. Preserve unrelated edits and generated files.
2. Replay the patches on the new revision in order. Resolve conflicts against upstream's current
   interfaces and regenerate each delta with `git diff --binary`. Include both Android helper
   distributions in the first patch when the package version or Android sources change.
3. Update the gitlink and `upstreamCommit` in `scripts/install-agent-device.mjs` together. Run the
   installation and build commands above twice to verify that the installer is idempotent.

## Verification after an update

```bash
cd vendor/agent-device
pnpm typecheck
pnpm exec vitest run --project unit-core        # hermetic suites
pnpm exec vitest run --project apple-runner     # XCTest runner suites
pnpm check:xctest-selection
pnpm build:xcuitest:ios
ANDROID_HOME="$HOME/Library/Android/sdk" AGENT_DEVICE_ANDROID_BUILD_TOOLS=36.0.0 \
  pnpm build:android
```

Build Android helpers in a disposable checkout when regenerating the binary patch. Running that
build in the installed checkout can replace signed artifacts and make the installer reject the
resulting local differences. From the Relay root, verify the copied helper and the patch installer.

```bash
node scripts/verify-android-snapshot-helper.mjs
node --test scripts/agent-device-patch-series.test.mjs
```
