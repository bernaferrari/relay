/** Help for the everyday verbs, and the exit-code table every surface shares. */

export const everydayExitCodes = `Exit codes:
  0  passed / success
  1  a Test failed: the product did not do what the Test expects (relay run, relay ci)
  2  usage: bad arguments or unknown command
  3  could not run: Relay was blocked (device, sign-in, harness), had no ready Test,
     or the server was unreachable
  4  auth (401/403)
  5  validation: malformed input
  6  conflict: the device is in use, or the app changed underneath the command
  7  cancelled (Ctrl-C)
  8  server error
  9  another command ran and reported failure
  10 the Test passed but screenshots are awaiting review
  11 not found: no App, Test, Run, or device with that name`;

export const projectConfigHelp = `Project defaults (relay.json, or .relay/config.json written by relay init):
  {"app": "Shop", "device": "ios", "url": "https://shop.example.com"}
  app and device apply to run, ci, tests, and record; url applies to new.`;

const usage: Record<string, string> = {
  init: `relay init [--url <url>] [--expect "text"] [--force] [--agent codex|claude|cursor] [--verify [--confirm]]

Create a starter test and optionally connect your coding agent.

Detects a local web project and writes .relay/config.json and .relay/tests/smoke.yaml.
Existing files are kept unless --force is passed. Mobile projects get recording instructions.
--expect checks visible text locally without a model key. A different existing starter stops setup.
--agent installs project-local MCP settings and a skill, then checks the connector.
Start Relay first for the live check. Existing agent settings are preserved.
--verify saves and runs only .relay/tests/smoke.yaml in a browser. Add --confirm to approve
the run after reviewing the test and URL. Model-backed checks may send screen content to a provider.

Examples:
  relay init
  relay init --url http://127.0.0.1:3000
  relay init --url http://127.0.0.1:3000 --expect "Welcome" --agent codex --verify --confirm
  relay ci .relay/tests --confirm`,
  new: `relay new "<what should work>" [--url <website>] [--app <name>] [--name <test name>]
relay new --file <test.yaml>

Describe what should work in plain English; Relay writes the steps and saves
the Test. Give --url for a website (the app is created on first use) or --app
for an existing app. --file saves a test file as written.
For a website, use one quoted command per line to run locally without a model.
Try Click "Save" and Check "Saved" is visible. See relay guide describe.

Examples:
  relay new "Add a shirt to the cart and check the total" --url https://shop.example.com
  relay new "Sign in and open settings" --app Shop`,
  ci: `relay ci [<app> | <folder of test files>] [--test <name>]... [--device ios|android|browser|<name>]
         [--commit SHA [--build-id ID]] [--cold]
         [--workers N] [--shard INDEX/COUNT] [--reproduce-failures] [--propose-repairs]
         [--confirm] [--output result.json] [--junit junit.xml] [--json]
  relay ci <app> --verify-repair <proposal-id> [--device <name>] [--output result.json]

Runs ready Tests concurrently (or only the --test ones),
waits for each, and prints one table. Tests that are not ready yet are listed
as skipped and do not fail the build.

--commit and --build-id identify the source and build under test.
--cold requests a cold start for each attempt.
--workers limits concurrent starts per host (1 to 64, default 8).
--shard 1/3 runs the first of three slices of the same suite across hosts.
--reproduce-failures repeats each eligible failed Test once, including its
actions. Use only with repeatable data. The first verdict still gates CI.
--propose-repairs submits observed replacement controls for review. It
never accepts a change, disables a check or updates a baseline.
--verify-repair runs only the original saved Test on the approved selector
revision. Missing proof or a failed check keeps CI red. Review separately
before running this command. Omit test files, sharding and repeat flags.
--output writes totals, verdicts, skipped Tests and grouped investigations; each verdict has status, summary,
and every step's expected and saw. --junit writes JUnit XML for CI dashboards.
--confirm accepts once-per-run guarded risk, such as opening the website under
test; destructive and human-only steps still do not run.
In GitHub Actions the same table, with each failure's expected and saw, is
added to the job summary automatically.
Paths are relative to the directory you run relay from.

Exit codes: 0 every Test passed, 1 at least one failed, 3 none failed but
something could not run (blocked, cancelled, or no ready Test).

Given a folder (or one .yaml file), Relay saves those test files first and
runs exactly those Tests.

Examples:
  relay ci relay/tests --confirm --output result.json --junit junit.xml
  relay ci shop --output result.json --junit junit.xml
  relay ci shop --test "Checkout works" --device android`,
  apply: `relay apply <test.yaml | folder>

Saves test files (and every .yaml under a folder). A file looks like:

  name: Train reservation
  mode: local
  url: http://127.0.0.1:4173/
  steps:
    - Click "Reserve seats"
    - check: '"Booking confirmed" is visible'

Local mode runs quoted browser steps without a model and rejects unsupported
commands. Omit mode for descriptions that need a model or existing recordings.

Plain text is an Action, check: is a Check. The same name (or id:) updates the
test in place. Steps with a recorded field require the original workspace
and unchanged action or check text. A missing recording stops the update.`,
  show: `relay show "<test name>" [--app <name>] [--portable [--url <website>]]

Prints a linear test as YAML. A recorded field points to a local step.
The file does not include the recording itself. Use a URL and plain steps
for a test you can share across workspaces. Edit branches, loops, manual
steps and modules in the app.

--portable converts a simple browser recording into a separate model-free
test. It copies named clicks, hovers, key presses and visible-text checks.
Review settings and screenshot baselines stay in the original workspace.
Supply --url to change the starting page or replace a missing browser.
Relay stops if any step needs the original workspace or includes typed input.
Review the URL, labels and checks before sharing the file.

  relay show "Reserve seats" --portable --url http://127.0.0.1:4173 > seats.yaml
  relay ci seats.yaml --device browser --confirm`,
  fix: `relay fix <runId> [<step>]

Writes a ready-to-paste prompt for a coding agent (Claude Code, Cursor,
Codex): the failed step's expected and saw, the screenshot and evidence
references, the exact command that re-runs the same saved Test, and the
scope the agent should keep. Paste it into your agent — or let the agent
run relay fix itself.

The run must have failed or been blocked; a passed run has nothing to fix.
<step> is a step position or id, for the rare run with several failed steps.

Examples:
  relay fix run-abc123
  relay fix run-abc123 2 --json`,
  apps: `relay apps

Lists your apps with their number of Tests.`,
  tests: `relay tests [<app>]

Lists the app's Tests and whether each is ready to run.`,
  gaps: `relay gaps [<app>] [--base <ref>] [--out <new-folder>]

Find observed paths without a linked check, unseen screens and Tests missing checks.
Uses recent run evidence. A passing visit alone cannot establish a checked outcome.
--base compares committed HEAD with the merge base and suggests Tests for review
by matching words in file paths. Never use these guesses to skip required Tests.
--out writes plan.json and review-only .yaml.draft files in a new directory.
Review the actions and replace suggested checks before renaming drafts to .yaml.
This command never edits your app, runs a Test, or contacts a model.

  relay gaps Shop
  relay gaps Shop --base origin/main --out ./review --json`,
  runs: `relay runs [<app>]

Lists the 20 most recent runs (newest first), optionally for one app.`,
  devices: `relay devices [--all]

Lists connected phones, booted simulators and emulators, and browsers. --all
also lists shut-down simulators. Pass the name, id, or just ios / android /
browser to --device.`,
  version: `relay --version

Prints the CLI version.`,
};

export function everydayHelpTopics(): string[] {
  return Object.keys(usage);
}

export function renderEverydayHelp(verb: string): string {
  return `Usage:\n  ${usage[verb] ?? ""}\n\n${projectConfigHelp}\n\n${everydayExitCodes}\n`;
}
