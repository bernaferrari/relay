# Your first Relay test

Use the [local train booking example](../examples/rail) to check a reservation in Chrome, Chromium, or Edge. The example resets on each page load. It needs no account, payment details, or model key.

## Try the bundled sample

Run `pnpm quick-start` from a fresh checkout. On the empty Tests page choose **Try sample → Start recording**. Click **Reserve seats**, then accept **Add check** for **Booking confirmed**. Stop, save, and run your test. The demo runs locally inside Relay.

## Start the standalone sample to change the outcome

Follow the [quick start](../README.md#quick-start) through `pnpm quick-start`. Leave Relay running. In a second terminal, from the same repository, start the sample website.

```bash
node examples/rail/server.mjs
```

Open `http://127.0.0.1:4173` in a browser to confirm you see a Zurich to Milan ticket. If the page is unavailable, check the sample terminal for a port conflict. The example uses port 4173 on the machine running Relay.

## Record the reservation

1. In Relay, choose **Tests → New test → Website → Record actions**.
2. Enter `http://127.0.0.1:4173` and select **Start recording**.
3. Click **Reserve seats** in Relay's live preview. Wait for **Booking confirmed**.
4. Choose **Add check or wait → Check it is on screen**. Enter `Booking confirmed` in **Text on screen** and choose **Add step**.
5. Choose **Stop and review**. Select the click and switch between **Before** and **After** to inspect what changed. **Recording verified** means Relay saw the result during recording.
6. Name the test **Reserve train seats** and choose **Save test**.

Choose **Run** to check that the saved steps work again. Choose **Open report** to inspect the result.

## Make the same test fail

In the sample terminal, press Ctrl+C and restart the server with the seats unavailable.

```bash
node examples/rail/server.mjs --sold-out
```

From the report, choose **Test details → Run** to repeat **Reserve train seats**. Use **Compare runs** to see both results or **Copy for agent** to copy the evidence and reproduction command. Open **Screenshots** in the report and choose the first step. The ticket says **Train sold out**. The second step waited for **Booking confirmed** and failed. Its planned screenshot is marked **Missing** because the check never passed.

[![The failed run shows a sold-out ticket and the missing confirmation capture.](../packages/site/public/images/rail-failed.webp)](../packages/site/public/images/rail-failed.webp)

- **Failed** means the app did something different from what the test expected.
- **Could not run** means Relay could not complete the test. Check that the sample is running at the original address and that Relay can open the browser.

Restart the sample without `--sold-out`. Rerun the original test and compare the attempts in **Run history**. Each attempt keeps its own evidence.

## Run it from a terminal

With both processes running, open another terminal in the Relay folder.

```bash
pnpm relay run "Reserve train seats" --device browser
pnpm relay runs
```

If you see **PASSED** followed by exit code **10**, the checks passed with screenshots awaiting [review](../packages/site/content/docs/workflows/review.mdx). The CLI prints the run ID so you can inspect that attempt.

When you finish, stop the sample with Ctrl+C. To replay this test later, restart the sample at the same address.

## Adapt it to your own site

Use a test account and an action you can safely repeat. Pick a check that distinguishes this attempt from earlier ones. For example, check for “Your order has been placed” on the confirmation screen. A receipt number that changes on every run would make a fixed text check fail.

[Save the test as YAML](../packages/site/content/docs/agents/test-files.mdx) for Git. Exported references to recorded interactions need the original workspace. Plain instructions can travel with the file and may require a configured model.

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
