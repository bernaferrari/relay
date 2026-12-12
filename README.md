<div align="center">

<img src="./packages/desktop/resources/relay-icon.png" alt="Relay" width="96" height="96" />

# Relay

**Local verification for coding agents.**<br />
Give Claude Code, Cursor, and Codex eyes and hands on web, Android, and iOS. Keep Tests in Git as plain-English YAML; recorded interactions replay deterministically at $0 model cost.

<p>
  <a href="./LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-0b0d12?style=flat-square" /></a>
  <img alt="Web, Android, iOS" src="https://img.shields.io/badge/runs_on-web_%C2%B7_android_%C2%B7_ios-3a63f5?style=flat-square" />
  <img alt="MCP and CLI" src="https://img.shields.io/badge/agents-MCP_%C2%B7_CLI-ec4f9a?style=flat-square" />
  <img alt="Local first" src="https://img.shields.io/badge/data-stays_on_your_machine-ff8a3d?style=flat-square" />
</p>

<p>
  <a href="https://relay-lime-pi.vercel.app"><strong>Website</strong></a> ·
  <a href="https://relay-lime-pi.vercel.app/docs">Documentation</a> ·
  <a href="#quick-start"><strong>Quick start</strong></a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#for-coding-agents">For agents</a> ·
  <a href="#platforms">Platforms</a> ·
  <a href="https://relay-lime-pi.vercel.app/docs/getting-started/first-test">Your first test</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./packages/site/public/images/readme-banner-dark.webp" />
  <img alt="Real eyes and hands for coding agents. Keep plain-English Tests in Git, deterministic replay at zero model cost, evidence stays on your machine." src="./packages/site/public/images/readme-banner-light.webp" width="100%" />
</picture>

</div>

## Catch a bug. Prove the fix.

Your agent changes checkout. When the change slides **Pay now** over the order total, the saved
Test fails and shows the screen. Fix the stylesheet, and the **same Test** proves the repair.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/readme/demo-dark.webp" />
  <img alt="Relay recording a checkout test, failing when Pay now covers the order total, fixing the stylesheet, and passing on rerun" src="./assets/readme/demo-light.webp" width="100%" />
</picture>

## Quick start

### Open the workspace

Install **Git**, **Node.js 24+**, **pnpm 12** and a browser such as Chrome, Chromium or Edge. Run these commands once to build the device runtime and open the web app.

```bash
git clone https://github.com/bernaferrari/relay.git
cd relay
pnpm run agent-device:install
pnpm run agent-device:build
pnpm install --frozen-lockfile
pnpm dev:web
```

Open the local URL printed by the web launcher. Leave that terminal running. Next time, run only `pnpm dev:web` from the Relay folder.

Choose **Tests → New test → Website → Record actions**, enter a URL and click **Start recording**.
Follow [Your first test](./packages/site/content/docs/getting-started/first-test.mdx) to add a check, save and replay.
Recorded steps need no model key. Running plain-English instructions requires a configured model.

**Save test** stores a recording in your local workspace. To version a test in Git, [write or export a YAML file](./packages/site/content/docs/agents/test-files.mdx). Recorded step references require the original workspace. To share a portable test, use a website URL and plain instructions.

Use `pnpm dev:desktop` for the desktop app. In another terminal, run `pnpm relay --help` for CLI commands or [connect your coding agent](#for-coding-agents).

## How it works

### 1 · Write or record

Choose **New test**, pick a website or a phone, and use your app. Taps, typing, and screens
become steps you can read and edit. Add a check for whatever has to stay true. Recorded interactions
replay exactly, without a model.

For a checkout, check a receipt number or a message unique to the current order. A visibility
check for “Confirmed” alone can also match an earlier order. New browser recordings remember
the sidebar or page content and nearby group labels when available. If the page gives two
orders the same context, Relay cannot tell them apart by text alone.

Prefer to write it? Author the Test as plain-English YAML in Git, or write _"Creating an API key
shows it in the list"_ and let Relay draft the steps. Description-based steps use a model unless
their interactions have been recorded or otherwise made exact: add a model key in
**Settings → Advanced**, or set `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, or
`OPENROUTER_API_KEY`.

### 2 · Run

Run the saved Test on your local browser, an Android phone or emulator, or an iPhone or
simulator. Each step shows what happened and how long it took. When a check fails, Relay says
what it **expected** and what it **saw**, next to the screenshot.

<a href="./assets/readme/app-run.webp">
<img alt="A Relay run: every step with its timing, and the screen it reached" src="./assets/readme/app-run.webp" width="100%" />
</a>

### 3 · Review

Every Run keeps lightweight evidence: screenshots, screen structure, an action timeline, and
diagnostics, with video when motion matters. Accept what looks right, flag what doesn't, and
the decision stays with the Run.

<a href="./assets/readme/app-review.webp">
<img alt="Screenshot review in Relay, with screenshot tools on the image and compact review controls" src="./assets/readme/app-review.webp" width="100%" />
</a>

### 4 · Map

The Map keeps the screens you reached and the paths between them. Open a screen to inspect it,
rename it, or use a known path in your next Test.

<a href="./assets/readme/app-map.webp">
<img alt="Relay's Map showing the recorded path from a product page to checkout" src="./assets/readme/app-map.webp" width="100%" />
</a>

## For coding agents

Claude Code, Cursor, and Codex can drive the same Apps, Tests, and Runs through the CLI or MCP.
An agent can rerun a flow, read the verdict, fix the cause, and run it again. Then you review the
exact Run it made.

Run CLI commands from the Relay folder in a second terminal. Substitute your saved test name and run ID.

```bash
pnpm relay run "Checkout" --device browser        # rerun a saved Test
pnpm relay inspect "YOUR_RUN_ID"                 # expected vs saw, step by step
pnpm relay guide                                  # bundled guides, no server needed
```

Add `--json` for machine-readable output. Agents can use these exit codes to decide what to do next.

| Code | Meaning                                                |
| ---- | ------------------------------------------------------ |
| `0`  | Passed                                                 |
| `1`  | A Test failed: the app didn't do what the Test expects |
| `3`  | Couldn't run: device, sign-in, or setup blocked it     |
| `10` | Passed, with screenshots waiting for review            |

`pnpm relay --help` lists every code.

For Claude Code, build the MCP connector and register it from the Relay folder. This example assumes the default local service on port 8787.

```bash
pnpm --filter @relay/mcp build
claude mcp add relay -- node "$PWD/packages/mcp/dist/relay-mcp.js" --server http://127.0.0.1:8787 --credential-source none --profile qa
```

For Cursor, Codex, or an authenticated service, follow the [MCP setup guide](./packages/site/content/docs/agents/mcp.mdx).

The `qa` profile covers the everyday loop: `relay_create_test`, `relay_run_test`,
`relay_get_verdict`, `relay_check_change`, and `relay_inspect_failure`. `device` adds live control
and recording, and `full` adds advanced raw operations. See the [MCP server](./packages/mcp/README.md)
and the [agent plugin and skills](./plugins/relay-proof/README.md).

## Platforms

| Target                           | What you need             | Guide                                                       |
| -------------------------------- | ------------------------- | ----------------------------------------------------------- |
| **Websites**                     | Chrome, Chromium, or Edge | [Browser](./packages/site/content/docs/devices/browser.mdx) |
| **Android** phones and emulators | `adb`                     | [Android](./packages/site/content/docs/devices/android.mdx) |
| **iPhone and iPad**, simulators  | A Mac with Xcode          | [iOS](./packages/site/content/docs/devices/ios.mdx)         |

In a source checkout, `pnpm doctor` reports anything missing for the targets you want.

## Why Relay

- **Git-native Tests.** Plain-English YAML is small enough for people and agents to write, review,
  and diff.
- **Deterministic replay.** Recorded interactions replay without a model, so repeating a verified
  flow costs $0 in model usage.
- **Evidence, not vibes.** Every step keeps the screen it reached, so a pass or a fail comes with
  proof you can look at.
- **Local first.** Tests, Runs, and screenshots stay in your workspace. Model-assisted steps send
  only what they need to the provider you choose.
  [Evidence & privacy](./packages/site/content/docs/reference/evidence.mdx)
- **Built for agents.** Honest exit codes, expected-vs-saw verdicts, fail-closed safety, and an MCP
  doctor that checks the connection before any device input.
- **Open source.** MIT licensed. Read it, change it, and run it yourself.

## Learn more

- [Your first test](./packages/site/content/docs/getting-started/first-test.mdx): record one flow in your own website.
- [Record a flow](./packages/site/content/docs/workflows/recording.mdx): record and edit a Test in
  your own app.
- [The Map](./packages/site/content/docs/workflows/map.mdx): how Runs grow it, and how to fix a screen it got wrong.
- [Plans and Data sets](./packages/site/content/docs/workflows/data-sets.mdx): run Tests together across inputs, languages, or devices.
- [Packaged runtime](./packages/runtime/README.md): run Relay from a local tarball.

## Contributing

Relay is in active development, and device support varies by platform. Issues and pull requests
are welcome.

```bash
vp check          # formatting and lint
pnpm typecheck    # type checks
pnpm test         # tests
pnpm test:recorded-browser  # record, replay, break and repair a local checkout in Chrome
pnpm dev:site     # the landing page and docs
```

`pnpm test:coverage` writes LCOV reports; CI requires at least 70% line coverage on changed
source. The website and guides live in
[packages/site](./packages/site/README.md).

## License

[MIT](./LICENSE) © Bernardo Ferrari
