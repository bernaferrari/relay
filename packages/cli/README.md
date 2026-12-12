# @relay/cli

Relay is a local-first verification tool for web and mobile products. The `relay` command starts or attaches to the local Relay service, saves Tests, runs them, and returns evidence-backed verdicts.

## Run from source

Follow the [workspace setup](https://github.com/bernaferrari/relay#quick-start) with Node.js 24 or newer. In a second terminal, open the Relay folder and run the following commands.

```bash
pnpm relay --help
export RELAY_CLI="$PWD/scripts/relay.mjs"
```

The CLI prints help without arguments. Run `pnpm dev:web` in the Relay folder to open the visual workspace.

## Start in a web project

In the same shell where you set `RELAY_CLI`, change to your project's root.

```bash
node "$RELAY_CLI" init
node "$RELAY_CLI" ci .relay/tests --confirm
```

The first command detects a running local development server when possible, writes `.relay/config.json` and `.relay/tests/smoke.yaml`, and prints the next commands. Configure a model key in the workspace before running plain-English tests, or record exact actions in the app for model-free replay.

## MCP

Follow the [MCP guide](https://github.com/bernaferrari/relay/blob/main/packages/site/content/docs/agents/mcp.mdx) to build the connector and attach an agent to the running service.

Use `node "$RELAY_CLI" guide` for task-specific CLI and MCP guidance.
