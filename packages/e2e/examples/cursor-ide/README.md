# Cursor IDE on one Mac

Use the signed-in English desktop app with one matching process, the sidebar and Projects visible, and no unsaved input or open dialogs. The runner needs macOS Accessibility permission, Swift and the workspace dependencies. Leave the IDE alone while the tests run. They bring it forward, open new chats and change the active workspace and environment.

## Run from Relay

In **Tests → Import code tests**, choose the absolute path to `packages/e2e/examples/cursor-ide`, trust this checkout and click **Run project**. You can also run `pnpm test:e2e:cursor:ide` at the repository root. One worker runs the [navigation](tests/navigation.e2e.ts) and [composer](tests/background.e2e.ts) checks with no retries or replay cache. They never submit a project or send a prompt.

| Test                                             | What it proves                                                                                          |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| Check the blank composer                         | New Chat opens with an empty prompt, workspace and environment controls, and no send action.            |
| Find the saved demo                              | Optional. The pinned project is visible and enabled in the sidebar.                                     |
| Cancel a draft                                   | A name can be edited, the draft can be discarded, and the next dialog opens blank.                      |
| Select a scratch workspace                       | Search is available. Selecting **Start from scratch** removes the branch selector.                      |
| Switch environments                              | Cloud exposes the operating system menu. Dismissing it preserves the platform. This Mac hides the menu. |
| Check local isolation                            | The local scratch composer has no branch, draft message, send action or transcript.                     |
| Reopen the cloud conversation                    | Optional. The saved project contains the same synthetic request and an exact answer from the Agent.     |
| Dismiss the repository picker                    | The first Escape returns to the blank draft. The next closes it without creating a project.             |
| Dismiss the workspace picker                     | Escape preserves the scratch workspace and empty prompt.                                                |
| Keep the local environment on Escape             | Reopening and dismissing the environment menu keeps the chat on This Mac.                               |
| Round trip between local and cloud               | Switching to Cloud and back keeps the scratch chat empty and branch-free.                               |
| Isolate a fresh chat from the saved conversation | Optional. New Chat clears the verified request and reply.                                               |

To add all three saved-project cases, put the eight-digit uppercase hex ID of an existing demo in `cursor-ide/.relay/review` and reopen the folder in Relay. The ID comes from the project name. This is machine-local and can be used by another Mac signed into the same test account. Remove the pin to run the nine default cases. With a pin, the project runs twelve checks. A missing project or incorrect answer fails the pinned check. Both conversation checks require the foreground. They open a blank composer first and check the pinned project name, the exact original request and the response within the Agent group. Neither sends a new request.

## Keep working in another app

Open **Project run options → Run one test in background**. Choose **Check the blank composer** or, when a demo is pinned, **Find the saved demo**. Refresh the project first if the menu is missing. Keep the Mac unlocked, Cursor open and unminimized, and a different app in front. You can keep working in that other app. The composer check can change the active chat inside Cursor. Use a dedicated test account and leave its prompt blank.

The macOS engine reads controls through Accessibility, checks the selected window and target, then sends input through [Vercel agent-desktop](https://agent-browser.dev/desktop/commands/interaction) in headless mode. The binary ships as a pinned workspace development dependency. A delivery receipt alone cannot pass a test. E2E checks the resulting interface. If an action could take focus or the target changes, the test stops without a foreground retry. Background mode records checks and timings only. A covered window can keep showing old pixels after the accessible controls change.

Use a dedicated foreground session for workspace and environment menus, typing into the project draft, reopening the transcript and visual evidence. This path can move focus. Clicking a project in the background did not reliably open its transcript in the installed build.

Other projects can set `"background": true` on individual journeys in `relay.map.json`, or at the root if all journeys support it. A journey can override the root setting. The project config must honor `RELAY_E2E_BACKGROUND=1` by selecting `embeddedDesktop({ attach: "interact", background: true })` and disabling screenshot calls. The runner validates the declaration again at launch. Only trusted code projects should be imported. These environment settings do not sandbox arbitrary test code.

## Explore the test map

Open **Tests → Code projects → cursor-ide → Test map** in Relay. **Test tree** groups tests by feature. **Paths** links steps with a shared starting sequence. Double-click a test or choose **Trace this test** to follow one path. Select a step for its recorded duration and, when available, its start state, destination and expected check.

Drag to pan, pinch to zoom and press **F** over the focused canvas to fit the graph. The timer button compares durations. For a shared step it uses the longest recorded interval. Use **Needs attention** to find failures and incomplete runs. Choose **Planned paths** to inspect the current map without running the tests. Open **History** on any previously run case or **Run history** on the map. Select a timestamp to see the exact step list and action timings for that run. **Compare with** defaults to the previous passing result for the same case and target. Comparisons stop at the first changed step. Use the arrow keys to move through the steps and **Show on map** to jump to the selected step. Older runs without a saved path show recorded step names and timings. Only steps with retained screenshots show image previews.

In **Screens**, select a screen to inspect arrivals, outgoing routes and recorded checks. Magnify previews to inspect details, or expand an image for the full window. Only successful arrival steps supply preview images. The gallery uses declared routes. It cannot discover screens no test has named.

**Quality** shows the results by test and execution. Select a cell to open that exact test result. **Run history** lets you move between attempts, choose a baseline and compare matching steps. Automatic comparisons in Relay use the previous success in the same recorded launch mode. **Compare screenshots** supports a divider and a pixel difference view. Align the window size before comparing pixels.

**Step replay** moves through saved outcomes without operating the app. Choose an even pace or use the measured step durations, including capture time. Select an action to seek within its step when timings are available. The frame shows the final state of that step. Time between steps is excluded. Use **Inspect step** to return to that point in the run.

## Measure first-pass reliability

Use a dedicated signed-in test account. A benchmark measures **one** journey repeatedly against the same running app. It does not create projects, send prompts, retry failures, or start a clean application profile between attempts. Keep other test runners off this Mac. The only read-only case is `saved`, which needs the demo pin described above. The default background mode also allows `composer`, which opens New Chat.

Run from the repository root. The first command checks the exact test selection without touching the app. The next two examples run separately. Reserve the entire desktop for the foreground example.

```sh
pnpm benchmark:e2e:desktop --case saved --repeat 100 --out sidebar --dry-run
pnpm benchmark:e2e:desktop --case saved --repeat 100 --out sidebar
pnpm benchmark:e2e:desktop --mode foreground --case workspace --repeat 100 --out workspace
```

- Use `--case saved` or `--case composer` in either mode. With `--mode foreground`, you can also select `workspace`, `cloud`, `local`, `cancel`, `blankProject`, `dismissPicker`, `dismissEnvironment`, `cloudReturn`, `reopen` or `freshAfterReview`. The last two also need a pin. Keep prompts empty and dismiss existing dialogs yourself. Open drafts or menus block navigation.
- `--repeat` accepts 1 through 1,000. Each attempt launches a separate pinned runner process with one worker and zero retries. A failed interactive journey stops the series so a later attempt cannot inherit an unknown UI. Only a clean assertion failure in the read-only sidebar check can continue. Interruption, a blocked attempt or a changed project stops the series.
- `--out` takes a **new name** using letters, numbers, hyphens and underscores. Under this project, `.relay/benchmarks/<name>/summary.json` updates after every attempt. Each numbered folder holds a private upstream report and diagnostic metadata. Video and screenshots are off. Raw reports may contain personal information. Use the numbered reports as inputs to the offline map.
- The summary separates failed assertions, blocked and interrupted runs, and unattempted repetitions. First-pass rate divides clean passes by all attempts. Median and p95 durations cover successful attempts only. The 99% assessment requires at least 100 completed attempts under the same app build, platform and initial control layout, with no missing evidence, blocked or interrupted attempts. It describes the observed sample only. Exit 0 requires every planned attempt to pass with comparable evidence, even if the 99% target was met. Inspect any nonzero exit.
- If the Mac locks or its session becomes inactive, the benchmark stops immediately, so unlock the runner's session and start again with a new output name.
- Two benchmark commands cannot run at once in the same checkout. If the machine crashed, confirm all processes stopped and the app is idle before removing the empty `.relay/desktop-benchmark.lock` directory.

## Capture window screenshots

Screenshots are off by default. To save a PNG after every named step, use a dedicated test account on macOS 14.2 or later. Grant Screen Recording to the runner. Choose the scope for one run.

- For the whole project, open **Tests → cursor-ide → Project run options** using the down arrow next to **Run project**, then choose **Run project with step screenshots**.
- For one case, select the test in **Test map** or **History** and choose **Run with screenshots**.
- For one terminal run from the repository root, use `RELAY_IDE_CAPTURE=1 pnpm test:e2e:cursor:ide`.

If the project was imported before it declared screenshot support, choose **Refresh tests** first. Relay sends `RELAY_E2E_CAPTURE_STEPS=1` only for the requested launch. It leaves the worker's defaults unchanged.

To opt in on every run in a dedicated checkout, optionally create this worker-local file.

```sh
mkdir -p packages/e2e/examples/cursor-ide/.relay
printf 'window\n' > packages/e2e/examples/cursor-ide/.relay/capture
```

Remove the local `.relay/capture` file to restore the default. An explicit `RELAY_IDE_CAPTURE=0` disables capture and rejects conflicting requests. Each step includes the capture time. On failure the runner attempts a screenshot without repeating the action or changing the original error.

The engine uses a single-window ScreenCaptureKit filter and withholds images if it finds a protected field or cannot verify the window. Separate system menus and other windows are excluded. All visible content inside the tested window can still appear, including account data, code, repository names and conversations. Keep the raw results and retained images private and review any image before sharing.

Other macOS projects can advertise support with `"captureSteps": true` in their top-level `relay.map.json`. When `process.env.RELAY_E2E_CAPTURE_STEPS === "1"`, set `capture: "window"` on `embeddedDesktop` and call `await app.screenshot("review")` inside a named `test.step`. The runner ties the screenshot to that exact step, so repeated visits remain distinct. The project-wide option requires every runnable test to support captures.

## Extend the map

[relay.map.json](relay.map.json) defines each route's starting state, action, destination and expected check. [Navigation](navigation.ts) exposes the same data to the tests and report. A new local test can reuse an existing path.

```json
{
  "inspectCloud": {
    "title": "Cloud Agents · Inspect the cloud workspace",
    "steps": ["newChat", "picker", "scratch", "openEnvironments", "useCloud"]
  }
}
```

1. Add the journey to `journeys` and include it in `cases` in [navigation.e2e.ts](tests/navigation.e2e.ts). Keep titles unique and use the format `Feature · Behavior`.
2. For a new route, add its accessible locator to [ui.ts](ui.ts) and its action and observable check to the local `actions` table. The test measures the action through the check. Keep secrets, account names and repository names out of the map.
3. Run `node --import tsx --test packages/e2e/examples/cursor-ide/navigation.test.ts` from the repository root. It checks connected paths, coverage, distinct labels and the boundaries around creating and sending. Run the IDE suite and export a new report after editing the map.

## One live project and one request

This is optional. Use an authorized test account. It leaves a project and conversation and can consume quota. The separate [live tests](../cursor-ide-live/tests) require a phase and run ID. Use the same terminal for the commands below, starting at the repository root.

Open **New Project**, leave the name blank and select **Repositories → Empty Workspace**. This picker may default to an actual repository even from a scratch chat. Its options are not always accessible to the desktop driver. The live test requires the explicit Empty Workspace label before filling the name and again before clicking Create.

```sh
cd packages/e2e/examples/cursor-ide-live
export E2E_TELEMETRY_DISABLED=1
export RELAY_IDE_RUN="$(node -p "require('node:crypto').randomBytes(4).toString('hex').toUpperCase()")"
echo "$RELAY_IDE_RUN"
RELAY_IDE_PHASE=create ../../node_modules/.bin/e2e run tests/create.e2e.ts --output .relay/create
```

Once the new project opens, check its name and the **Run on Cloud** control. The send phase verifies the same project, an empty prompt, no branch selector and Cloud selection. It sends one synthetic data problem. [The local calculation](telemetry.ts) rejects invalid frames, counts duplicates and computes the gaps and sum. Only an exact reply inside the Agent section of the transcript passes.

```sh
RELAY_IDE_PHASE=send ../../node_modules/.bin/e2e run tests/send.e2e.ts --output .relay/send
RELAY_IDE_PHASE=reopen ../../node_modules/.bin/e2e run tests/reopen.e2e.ts --output .relay/reopen
mkdir -p ../cursor-ide/.relay
printf '%s\n' "$RELAY_IDE_RUN" > ../cursor-ide/.relay/review
cd ../../../..
```

Exclusive receipts in `cursor-ide-live/.relay/ide/<id>` guard each irreversible click in this checkout. Keep them if a run times out. Inspect the project and use only the reopen phase to verify a response that arrived late. The receipts do not coordinate across checkouts or machines. A fresh ID authorizes a separate project in the test code, so use one only for a deliberately new demo.

## Share the evidence

From the repository root, generate a new standalone HTML file. Supply only the reports you ran. The example combines one direct local suite and the three live phases. For a Relay run, use `cursor-ide/.relay/e2e/<execution-id>/upstream/report.json` instead of the direct suite's report.

```sh
base="$PWD/packages/e2e/examples"
pnpm report:e2e:cursor:ide \
  --report "$base/cursor-ide/.relay/upstream/report.json" \
  --report "$base/cursor-ide-live/.relay/create/report.json" \
  --report "$base/cursor-ide-live/.relay/send/report.json" \
  --report "$base/cursor-ide-live/.relay/reopen/report.json" \
  --out "$PWD/relay-ide-$(date +%s).html"
```

Add one `--report` per run for medians, sample counts and ranges. Use a new output path each time. The report includes reviewed route names, synthetic results, observed durations and source digests. Keep raw reports private because they contain locator values, prompt text and local paths.

To share an interactive test map, use `pnpm map:e2e:cursor:ide` with the same report arguments and a new `--out` filename. The standalone HTML works offline. **Latest per test** combines the most recent result of each journey. Select a run to inspect just that execution. The map preserves interrupted runs, skipped cases and steps that were never reached. Times come from the runner. The file includes reviewed action labels and timings and excludes screenshots by default. Opening it cannot launch tests or send messages.

The Cloud interval starts at the send step and ends when the exact answer is visible. It includes UI and accessibility polling. No worker-side timestamps are assumed. Each test duration also includes runner setup and cleanup. Nested times overlap their parent and should not be added to it. Compare similar machines, builds, workloads and signed-in states.

### Include reviewed screenshots

Use a trusted local report collected with window capture enabled. Keep its sibling `results/` directory in place. The following command creates a new private directory with eligible PNGs and a review list. To prepare multiple runs, repeat `--report` for each one.

```sh
report="$PWD/packages/e2e/examples/cursor-ide/.relay/upstream/report.json"
review="$PWD/packages/e2e/examples/cursor-ide/.relay/frames-$(date +%s)"
node --import tsx packages/e2e/scripts/ide-frames.ts --report "$report" --out "$review"
```

Open `review.html` inside that private directory in your browser. Inspect the project names, workspace, account and messages. Draw opaque masks over private areas and approve each image separately. Save the downloaded `approved.json` alongside `review.html` and its PNGs. Keep the originals private. The untouched `review.json` inventory includes every image and has no masks.

The exporter overwrites masked pixels in a new PNG before embedding it. Each mask is an integer rectangle `[left, top, width, height]` in the original PNG. Out-of-bounds rectangles and modified source images stop the export. Anyone with the HTML can extract the embedded images. Omit `--approved-frames` to exclude all screenshots.

```sh
pnpm map:e2e:cursor:ide --report "$report" --approved-frames "$review/approved.json" \
  --out "$PWD/relay-ide-map-$(date +%s).html"
```

The exporter verifies the report and image digests, the test and the exact occurrence of the named step. It strips ancillary PNG metadata. Changed files and mismatched approvals fail the export. Use all the corresponding `--report` inputs when combining runs. A review can include up to 128 PNGs of at most 8 MiB each and 64 MiB in total.
