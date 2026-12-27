# Prepare a Mac worker

Run this from the trusted Relay checkout on the Mac that will run the tests. Use the desktop login and launcher intended for scheduled jobs. The first command needs only the local project and the build. No pool, credentials, or service is required for projects without browser approval.

```sh
pnpm --silent e2e:preflight --project /opt/qa/tests --artifact /Applications/Example.app
```

Preflight reads a Relay-generated project's manifest, configuration, driver files and test sources as data. It checks the installed E2E runner, declared desktop dependencies and native binding. For the embedded driver it looks for a selected Swift toolchain. For recorded browser approval it checks the matching headless Chromium installation and [session file permissions](examples/desktop-sign-in/HANDOFF.md). It never opens the app, imports the project, discovers tests, starts a browser, reads a session credential or requests permission. Keep credentials outside both fingerprinted trees.

The Mac probe checks for an active, unlocked console under the current login and asks macOS whether the probing process has Accessibility access. Permissions can vary by launcher. After reviewing the project, run a harmless desktop smoke test in the actual worker session to verify the controls, account and target build.

## Add a second Mac

Copy the same reviewed source and build, then restore the pinned dependencies locally. Avoid copying the original Mac's `node_modules` links, test data, profiles or sessions. Run the same command on each Mac. Matching project and build fingerprints indicate matching [fleet inputs](FLEET.md). Installed packages and run outputs are outside the project fingerprint.

If you already have a plan, compare both fingerprints against that plan. Optionally check the existing pool on this host.

```sh
pnpm --silent e2e:preflight --project /opt/qa/tests --artifact /Applications/Example.app \
  --run /Volumes/qa/results/trial-001 --probe-pool /Volumes/qa/results --json
```

- `--run` takes the directory containing `plan.json`. It verifies the plan and compares its macOS project and artifact fingerprints. Historical plans work for comparison. This does not claim work or authorize an expired run.
- `--probe-pool` opts into a temporary directory outside the project, app and run. Two local contenders attempt the same claim, then Relay replaces a receipt and reads it back. The probe removes its directory. Run this once per worker. One host cannot establish atomicity across a network, so rehearse a shared run before scheduling real work.
- `--json` prints fixed check names, pass flags, guidance and available fingerprints. It omits paths, usernames, credentials, test names, subprocess output and exception text. Use `--silent` to suppress pnpm's command echo too.

Exit **0** means the requested checks passed. Exit **1** indicates at least one blocker. Exit **3** indicates invalid arguments or an unexpected command failure. Static inspection follows the generated file conventions. It cannot prove that custom code honors the selected build or a session cookie remains valid. Test inventory is always marked `not-run`. [Planning and execution](FLEET.md) require separate project review and explicit trust.
