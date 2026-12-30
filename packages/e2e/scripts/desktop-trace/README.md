# Desktop trace on macOS

The embedded Relay driver records local metadata for the first app launch of each test attempt. It stores the app release and build when available, macOS version and architecture, and a structural summary of the first observed nonempty accessibility tree. This works with foreground and background checks. The upstream desktop engine has a separate artifact format.

## Record a foreground attempt

Use a dedicated test account and synthetic data. Leave the Mac unlocked, with the tested app visible and in front. Screen Recording permission must already be granted to the runner on macOS 14.2 or later. The driver never requests that permission. Keep the tested window stationary.

To opt into a trace when invoking the E2E executable directly, run this in a trusted embedded desktop project with E2E installed.

```sh
RELAY_E2E_TRACE=1 E2E_TELEMETRY_DISABLED=1 pnpm exec e2e run
```

This runs the selected project. Check its tests before starting. Use a new output directory when preserving previous results. A background attempt rejects this option. Trace recording is separate from step screenshots.

A trace adds observed layout changes, CPU and resident memory samples and a silent, single-window movie when available. The driver waits for a focused target window and uses a ScreenCaptureKit window filter. It excludes the cursor, audio and child windows. It checks the window, focus, overlapping regular windows and protected controls before accepting frames. Frames covered by an overlapping window are skipped and counted. A same-process title bar surface that matches all three accessibility window controls is treated as window chrome. The stream excludes that surface. Relay withholds the movie if the window is still covered at the end, or if focus, identity or protection checks fail at any point. A missing recording carries an issue in the JSON. Failure to record a movie does not imply an application failure.

**Treat every recording as private.** Accessibility checks cannot detect every form of sensitive content. A custom-drawn input or a chat message can still be visible. Window video is not masked by screenshot export approvals. Never publish raw attempt directories without review.

## Inspect the files

Find `desktop-trace.json` in the runner's `results/<case>/attempt-<number>/` directory. Select only the referenced `desktop-window.mp4` in that directory. Incomplete files under `.capture-*` are private staging data and may remain after an abrupt process kill.

The [version 1 schema](../../desktop/trace.ts) uses epoch milliseconds. Each state has a short structural ID derived from visible roles, parent relationships and disabled status. Names, values, test IDs and positions do not enter that calculation. Identical structures may represent different pages. States are recorded when E2E reads the app and capped at 512 changes. A missing observation leaves the list empty.

Samples cover the tested process only, excluding helpers. One busy core is 100% CPU, so a multithreaded process can exceed 100%. Resident memory is in bytes. Sampling runs every half second for at most 600 samples. The movie is capped at five minutes, five frames per second and 1440 pixels on its longest edge. Subtract the movie start time from a step timestamp to seek within the clip. The start can be later than the attempt start. A subsequent app restart in the same attempt does not replace the original evidence.

## Verify capture without touching a running app

From `packages/e2e`, the optional test records a synthetic panel created by its own process behind the desktop, decodes the resulting MP4 and checks for actual color changes, a silent video track and resource samples. It skips if permission is missing. Temporary files are removed after the probe.

```sh
RELAY_TRACE_PROBE=1 node --import tsx --test scripts/desktop-trace/probe.test.ts
```
