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
  init: `relay init [--url <url>] [--force] [--agent codex|claude|cursor] [--verify [--confirm]]

Create a starter test and optionally connect your coding agent.

Detects a local web project and writes .relay/config.json and .relay/tests/smoke.yaml.
Existing files are kept unless --force is passed. Mobile projects get recording instructions.
--agent installs project-local MCP settings and a skill, then checks the connector.
Start Relay first for the live check. Existing agent settings are preserved.
--verify saves and runs only .relay/tests/smoke.yaml on a browser. A model may receive screen content.

Examples:
  relay init
  relay init --url http://127.0.0.1:3000
  relay ci .relay/tests --confirm`,
  new: `relay new "<what should work>" [--url <website>] [--app <name>] [--name <test name>]
relay new --file <test.yaml>

Describe what should work in plain English; Relay writes the steps and saves
the Test. Give --url for a website (the app is created on first use) or --app
for an existing app. --file saves a test file as written.

Examples:
  relay new "Add a shirt to the cart and check the total" --url https://shop.example.com
  relay new "Sign in and open settings" --app Shop`,
  ci: `relay ci [<app> | <folder of test files>] [--test <name>]... [--device ios|android|browser|<name>]
         [--confirm] [--output result.json] [--junit junit.xml] [--json]

Runs every ready Test of the app one after another (or only the --test ones),
waits for each, and prints one table. Tests that are not ready yet are listed
as skipped and do not fail the build.

--output writes {totals, verdicts, skipped}; each verdict has status, summary,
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

  name: Create an API key
  url: https://shop.example/settings
  steps:
    - Open the API keys page
    - Create a new API key
    - check: The new key is listed

Plain text is an Action, check: is a Check. The same name (or id:) updates the
test in place. Steps with a recorded field require the original workspace
and unchanged action or check text. A missing recording stops the update.`,
  show: `relay show "<test name>" [--app <name>]

Prints a linear test as YAML. A recorded field points to a local step.
The file does not include the recording itself. Use a URL and plain steps
for a test you can share across workspaces. Edit branches, loops, manual
steps and modules in the app.`,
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
