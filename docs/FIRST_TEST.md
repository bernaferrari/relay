# Your first Relay test

Record one short journey in your own website, run it again, and review what Relay saw.

This is the contributor path from source. Relay's runtime and MCP packages are local release candidates; there is no published npm package or qualified standalone desktop installer to download yet. If you already have the matching tarballs, use the [runtime candidate instructions](../packages/runtime/README.md).

## Start Relay

Install Node.js 24+, pnpm, the Vite+ CLI (`vp`), and Chrome, Chromium, or Edge. Recorded steps need no account, model key, Android tools, or iOS tools.

```bash
git clone https://github.com/bernaferrari/relay.git
cd relay
vp install
pnpm doctor -- --web
pnpm ensure:serve
pnpm dev:web       # or pnpm dev:desktop
```

The doctor reports missing prerequisites. For a custom browser installation, set `RELAY_BROWSER_EXECUTABLE` to its absolute executable path before starting Relay.

## Record one flow

Choose **New test**, pick **Website**, and enter your site's address (`localhost:3000` works). Relay opens a fresh browser. Click through the journey the way you normally would; each action becomes a step. Add a **check** where something must be true and a **screenshot** where you want to look at the screen later. Then choose **Stop and review**, and **Save**.

## Run it again

Open the test and press **Run**. Relay repeats every step in a fresh browser and shows each one with its timing and the screen it reached. When a check fails, it shows what it **expected** and what it **saw**, next to the screenshot.

A passing check is not an appearance approval. Open the run's **Screenshots** to mark each screen **Looks correct** or **Report issue**.

## Stub browser network responses

A browser test can declare small static network fixtures beside its steps. Use them for deterministic empty states, failure statuses, and slow responses:

```yaml
name: Empty cart
url: https://shop.example/cart
stubs:
  - url: "**/api/cart/items"
    method: GET
    status: 200
    json: []
  - url: "**/api/checkout"
    method: POST
    status: 500
    json:
      error: payment_unavailable
  - url: "**/api/recommendations"
    delayMs: 1200
    json: []
steps:
  - Open the cart
  - check: The cart is empty
```

`url` is an absolute URL or a Playwright-style glob beginning with `*`. `method` is optional; without it every method matches. `status` defaults to `200`, `json` is optional static JSON, and `delayMs` waits before the deterministic response. Rules are evaluated in file order and the first matching rule wins. A request that matches no rule continues to the real network unchanged.

Stub values are frozen with the test and compiled execution plan. Changing one changes the run identity, so saved replay/cache state cannot be reused silently. They are installed before the browser's first navigation. Runs record which rules were active, how many times each fired, and the matched request URLs in browser network evidence. Native Android and iOS tests reject network stubs instead of ignoring them. Because one browser session has one network fixture set, combined/multi-test runs reject stubbed tests; run those tests individually.

The format deliberately has no custom response headers, record mode, or passthrough mode. Secrets and `{{variables}}` are not interpolated in stub URLs or bodies; use static fixture data only.

## Repeat it anywhere

```bash
pnpm relay run "Checkout" --device browser
```

The CLI, the app, and MCP agents drive the same saved test, so an agent can rerun it, read the verdict, fix the cause, and run it again.
