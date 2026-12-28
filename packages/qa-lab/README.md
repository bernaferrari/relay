# Self-hosted SMS verification for staging

One broker coordinates dedicated test phones across Relay servers and desktop E2E workers. Start with a single Mac. Add workers by giving each Mac a separate credential for the same broker. No managed service or shared database volume is required.

This path works with a staging backend you control. The broker creates a synthetic challenge. Your provider delivers it to an Android phone. The phone checks the app address, alias, format and checksum and sends back only a random receipt ID and alias. The broker releases its original test value to the owning worker once. Your staging app verifies the submission, and Relay checks the signed-in screen. The receiver has no SMS inbox permission. Use [Operator mode](../../docs/PHONE_LAB.md) for third-party sign-ins.

## Try it with no hardware

From the repository root with workspace dependencies installed, run

```sh
pnpm qa:lab rehearse
pnpm test:e2e:qa-lab
pnpm --filter @relay/qa-lab test
```

The rehearsal starts a temporary broker and two Node processes. They run in parallel on different aliases and queue for the same alias. Both submit a synthetic fixture and all leases must clear. The [desktop example](../e2e/examples/desktop-lab/README.md) launches a fresh local Electron app on macOS. These checks simulate the handset and never send an SMS.

## Provision a private lab

1. Build and sign the [Android receiver](../../tools/qa-receiver/README.md). Set `APP_HASH` to the 11-character hash of the installed signed APK. Use the same build for each receiver.
2. On the broker host, create a **new** directory outside the checkout. Use one public alias per dedicated test number and a separate worker file per Mac. Replace the example HTTPS origin with your internal address.

```sh
LAB="$HOME/relay-qa-lab"
pnpm qa:lab init --dir "$LAB" --workers 5 --alias lab-west --alias lab-east \
  --app-hash "$APP_HASH" --url https://lab.example.test
pnpm qa:lab serve --config "$LAB/broker.json"
```

The default listener is `127.0.0.1:8787`. For an isolated local setup, omit `--url` and use the receiver guide's USB reverse mapping. Use `--port` to select a different local port. For several Macs use a private HTTPS reverse proxy, a certificate trusted by the workers and Android, and a firewall restricted to the lab. A minimal Caddy site for an existing trusted domain is

```caddyfile
lab.example.test {
    reverse_proxy 127.0.0.1:8787
}
```

Forward Authorization intact. Disable proxy request retries, body capture and access logs containing credentials. Do not expose this service to the public internet. Run one broker with a process supervisor, a fixed working directory, the exact installed Node executable and arguments `--import tsx packages/qa-lab/src/cli.ts serve --config /absolute/path/broker.json`. Check `GET /health` for liveness. Keep `lab.sqlite` alongside the configuration on local storage. Never synchronize an open SQLite journal between hosts.

| Private file                            | Destination                                                                   |
| --------------------------------------- | ----------------------------------------------------------------------------- |
| `broker.json`                           | Broker host only. Contains the full inventory and credentials.                |
| `worker-1.json` through `worker-5.json` | One file per trusted worker host.                                             |
| `backend.json`                          | Staging login service only.                                                   |
| `receiver-lab-west.json`                | Provision only this alias, origin and token in the corresponding Android app. |

Deliver files through your existing secret manager. Use directory mode 0700, file mode 0600 and the service user's ownership. Configuration files must be regular files. Do not commit them or put credentials in recipes, command arguments or evidence. Use a separate broker per trust boundary. All workers of one broker can reserve its inventory.

3. Start the receiver on each dedicated Android phone. Keep it powered with **Relay QA Receiver** in the foreground. Restart listening after the app leaves the foreground or the phone restarts. A listening handset sends a heartbeat every ten seconds. After 30 seconds without one the broker refuses new challenges.
4. Set the following variable in the environment of the process that launches Relay or E2E on each worker. For scheduled jobs, include the absolute file path in the service environment. A shell export has no effect on an already running service.

```sh
export RELAY_QA_LAB_WORKER="$HOME/.config/relay/worker-1.json"
pnpm qa:lab status
pnpm qa:lab status --phones
```

The first command reports active leases, queued requests and pending challenges. The second reports each alias's readiness, occupancy and queue depth. Check that each expected phone is ready before running the first real delivery.

## Connect the staging backend

Restrict this integration to a separate staging deployment and an allowlist of dedicated accounts and numbers. The staging service resolves the alias and destination from that allowlist. Never accept the number or alias from a client. Keep the normal staging session checks, expiry, single use, attempt limits, rate limits and provider spending limits. Disable this integration in production.

The workspace includes a Node helper. In this example, `stage` and `sms` represent your existing account store and SMS provider. Capture the public reservation ID at the start of sign-in, before any queued work. Save it with the sign-in session. A delayed sender must use the original ID.

```ts
import { randomUUID } from "node:crypto";
import { createLabBackend, readLabBackend } from "@relay/qa-lab/backend";

const lab = createLabBackend(await readLabBackend("/private/relay/backend.json"));

async function begin(sessionId: string) {
  const account = await stage.requireDedicatedTestAccount(sessionId);
  const reservationId = await lab.reservation(account.alias);
  await stage.bindOnce(sessionId, { reservationId, requestId: randomUUID() });
}

async function send(sessionId: string) {
  const { alias, number, reservationId, requestId } = await stage.requireBoundSession(sessionId);
  const { code, message, expiresAt } = await lab.challenge({ alias, reservationId, requestId });
  await stage.expectSingleUseTestValue(sessionId, code, expiresAt);
  await sms.send({ to: number, body: message, idempotencyKey: requestId });
}
```

Other languages can POST JSON with the backend bearer token to `/v1/reservation` with `{alias}` and then `/v1/challenge` with `{alias, reservationId, requestId}`. The first returns `{reservationId}`. The second returns `{code, message, expiresAt}` with a six-character string and a Unix millisecond deadline. The broker rejects client-provided codes and messages. Send the returned message unchanged, including the newline and [signed app hash](https://developers.google.com/identity/sms-retriever/verify). Keep request bodies and responses out of logs. If a send has an uncertain outcome, end the run and investigate before requesting another one.

## Run tests

For a saved Relay test, follow [Automatic phone verification](../../docs/PHONE_LAB.md). For a trusted E2E project, wrap the request, entry and final assertion in `verifyLabSms`. The following adapter uses app-specific test controls defined by your project.

```ts
import { verifyLabSms } from "@relay/e2e/qa-lab";

await verifyLabSms({
  alias: "lab-west",
  request: async () => {
    await app.startStagingLogin();
    await app.waitForCodeField();
  },
  enter: async (value, assertActive) => {
    assertActive();
    await app.enterInMaskedField(value);
    assertActive();
    await app.submit();
    await app.waitForAccountHome();
  },
  signedIn: () => app.accountHomeIsVisible(),
});
```

Check that the signed-in control is absent at the start. The helper calls `signedIn` again after entry. A staging-specific test harness can pass the public ID supplied to `request(reservationId)` to its server for an additional match. Do not put it in the SMS. Disable traces, screenshots, action argument logging and automatic retries around this interaction. For multi-account scenarios, use `withLabPhones(["lab-east", "lab-west"], run, { requireReady: ["lab-east", "lab-west"] })` and call `lease.enter` inside the reservation. Check `lease.assertActive()` before each mutation, especially after long waits.

## Operate and scale

- Relay claims the full set of 1–16 aliases atomically. Conflicting claims wait in arrival order. Disjoint claims can run together. A saved test holds its aliases through completion. An E2E helper holds them for the callback. Keep that interval short.
- Workers renew every ten seconds. Unpolled queue entries expire after 15 seconds and idle leases after 45 seconds. Workers stop trusting an unrenewed grant after 35 seconds. The worker queue budget defaults to five minutes. Set `queueTimeoutMs` between 1000 and 3600000 in a worker file and allow enough time in the E2E runner for the queue, delivery and assertion.
- Only one challenge can be pending per alias. It expires after two minutes. A restart preserves leases, the queue and replay markers. It discards the in-memory challenges and readiness. Wait for the phones to reconnect, review interrupted sends and start fresh runs. The database retains one compact replay marker per request. Include it in disk monitoring.
- To rotate credentials or add phones, drain the queue, stop the broker, update its inventory and provision matching private role files. Keep the same journal. Each additional worker or receiver needs an independent random token. Start one broker and verify readiness again.
- For a three-hour cycle, one receiver can handle at most `10800 / seconds held per test` serial reservations. At 45 seconds each, 800 SMS tests need at least four receivers before adding headroom. More Macs alone cannot increase that limit. Keep a small set of end-to-end delivery checks and use approved staging sessions for unrelated tests. See the [desktop fleet guide](../e2e/FLEET.md) for scheduling and evidence transport.
