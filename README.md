# Relay

**Record a test once. Replay it from the app, a terminal, or a coding agent.** Relay drives a browser, Android device, or iPhone and saves the steps and screenshots locally. Recorded actions and visible-text checks work without a model key.

[Quick start](#quick-start) · [First test](./docs/FIRST_TEST.md) · [Coding agents](#for-coding-agents) · [Documentation](https://relay-lime-pi.vercel.app/docs) · [MIT license](./LICENSE)

<a href="./packages/site/public/images/rail-review.webp">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./packages/site/public/images/rail-review-dark.webp" />
    <img src="./packages/site/public/images/rail-review.webp" width="100%" alt="Relay shows the recorded click on Reserve seats and a check for Booking confirmed." />
  </picture>
</a>

## Quick start

For a website test, install **Git**, **Node.js 24+**, **pnpm 12**, and **Chrome, Chromium, or Edge**. Run these commands from a terminal. The first two pnpm scripts prepare the device runtime used by Relay.

```bash
git clone https://github.com/bernaferrari/relay.git
cd relay
pnpm run agent-device:install
pnpm run agent-device:build
pnpm install --frozen-lockfile
pnpm run doctor --web
pnpm dev:web
```

Open the URL printed by the launcher and leave the terminal running. Next time, just run `pnpm dev:web` from the Relay folder. For the desktop app, use `pnpm dev:desktop`. See [installation](./packages/site/content/docs/getting-started/installation.mdx) for other setups.

### Try the train booking

In a second terminal, run the [sample site](./examples/rail) from the Relay folder. It only runs on your machine and makes no real bookings.

```bash
node examples/rail/server.mjs
```

1. In Relay, choose **Tests → New test → Website → Record actions**. Enter `http://127.0.0.1:4173` and select **Start recording**.
2. Click **Reserve seats** inside the preview. Wait for **Booking confirmed**.
3. Choose **Add check or wait → Check it is on screen**, enter `Booking confirmed` in **Text on screen**, then **Add step**.
4. Choose **Stop and review**, name the test **Reserve train seats**, and select **Save test**.
5. Select **Run**, then **Open report**. The first run should pass.

## How it works

The recording captures what you did. The check states what must happen. To see why that matters, stop **only the sample server** with Ctrl+C and restart it with a sold-out train.

```bash
node examples/rail/server.mjs --sold-out
```

From the report, choose **Test details → Run**. The click still works, but the page says **Train sold out**. In **Open report → Screenshots**, select the first step. The second screenshot is marked **Missing** because the confirmation check failed before Relay could capture it.

<a href="./packages/site/public/images/rail-failed.webp">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./packages/site/public/images/rail-failed-dark.webp" />
    <img src="./packages/site/public/images/rail-failed.webp" width="100%" alt="The failed run shows Train sold out on the ticket where the test expected Booking confirmed." />
  </picture>
</a>

Restart the sample without `--sold-out` and rerun the saved test to see it pass again. The [walkthrough](./docs/FIRST_TEST.md) explains how to read the result and adapt the test to your app.

## For coding agents

Claude Code, Cursor, and Codex can use the same local tests and reports through the CLI or MCP. With Relay and the sample running, try this from the Relay folder in another terminal.

```bash
pnpm relay run "Reserve train seats" --device browser
pnpm relay runs
```

If the CLI prints **PASSED** and pnpm reports exit code **10**, the checks passed and screenshots are waiting for review. Open **Screenshots** in the report to review them.

Use `pnpm relay inspect "YOUR_RUN_ID"` with the ID from the run list. For a failed run, `pnpm relay fix "YOUR_RUN_ID"` prepares a [prompt for your agent](./packages/site/content/docs/agents/fix.mdx) with evidence and a rerun command. Add `--json` for structured output. The [CLI guide](./packages/site/content/docs/agents/cli.mdx) covers other commands.

| Exit code | Meaning                    | Next step                                         |
| --------- | -------------------------- | ------------------------------------------------- |
| `0`       | Passed                     | Read the report if you need evidence.             |
| `1`       | A test failed              | Inspect the failing step before changing the app. |
| `3`       | Could not run              | Check the service, device, and sign-in.           |
| `10`      | Passed with review pending | Review the requested screenshots.                 |

For Claude Code with the default local service on port 8787, build and register the MCP connector from the Relay folder.

```bash
pnpm --filter @relay/mcp build
claude mcp add relay -- node "$PWD/packages/mcp/dist/relay-mcp.js" --server http://127.0.0.1:8787 --credential-source none --profile qa
```

See [MCP setup](./packages/site/content/docs/agents/mcp.mdx) for Cursor, Codex, authenticated services, and live device control. The [agent plugin](./plugins/relay-proof/README.md) includes workflows for checking a change.

## Platforms

| Target                                                          | Requirements                                         |
| --------------------------------------------------------------- | ---------------------------------------------------- |
| [Websites](./packages/site/content/docs/devices/browser.mdx)    | Chrome, Chromium, or Edge                            |
| [Android](./packages/site/content/docs/devices/android.mdx)     | A phone or emulator and `adb`                        |
| [iPhone and iPad](./packages/site/content/docs/devices/ios.mdx) | A Mac with Xcode and a simulator or connected device |

## Working with your own app

- **[Record a flow](./packages/site/content/docs/workflows/recording.mdx).** Check for a message that appears only after a successful action, such as “Your order has been placed.” Avoid order numbers that change on every run.
- **[Keep tests in Git](./packages/site/content/docs/agents/test-files.mdx).** **Save test** stores a recording in your workspace. Export YAML for version control. Recorded references need the original workspace. For a portable website test, write a URL and plain instructions.
- **[Configure a model](./packages/site/content/docs/getting-started/installation.mdx).** Describing new steps or asking a model to judge a screen requires a provider. Model-assisted steps can send screen content to that provider. See [evidence and privacy](./packages/site/content/docs/reference/evidence.mdx).
- **[Review screenshots](./packages/site/content/docs/workflows/review.mdx).** A text check can pass even when a button overlaps the price. Inspect the image before approving its appearance.
- **[Explore the map](./packages/site/content/docs/workflows/map.mdx)** to see how screens connect, or [run a plan](./packages/site/content/docs/workflows/data-sets.mdx) across inputs and devices.

## Contributing

```bash
pnpm run check
pnpm typecheck
pnpm test
pnpm test:recorded-browser
pnpm dev:site
```

The browser check records a local checkout, breaks it, and verifies the repair in Chrome. See the [website guide](./packages/site/README.md) for documentation builds.

## License

[MIT](./LICENSE) © Bernardo Ferrari
