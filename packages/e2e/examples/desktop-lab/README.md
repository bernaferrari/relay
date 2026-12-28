# Local desktop SMS verification

Run these commands from the repository root after installing the workspace dependencies. The test uses the Electron binary from Relay Desktop. It needs a graphical session, with no phone, account, SMS provider or external lab required.

```sh
cd packages/e2e/examples/desktop-lab
E2E_TELEMETRY_DISABLED=1 ../../node_modules/.bin/e2e run
```

Each test starts an in-memory QA broker, a staging backend on loopback and a fresh Electron app. The worker reserves `lab-west` before it clicks **Request test SMS**. The backend asks the broker to issue a synthetic challenge and simulates a phone acknowledging the delivery nonce. Only the worker holding the reservation can consume the fixture.

The first test enters the fixture in the masked field, taps **Verify** and checks that **My account** appears. The second changes a digit and checks that the app rejects it. Both tests verify that the reservation is released. Tracing, video and retries are disabled.

To use the same controls in Relay’s test editor, choose **Phone verification → Automatic** and set the field label to `Verification code`, the submit label to `Verify` and the signed-in check to `My account`. This example’s broker and app stop after each test. A separate Relay run needs a configured worker, a test receiver and a staging backend connected to the same self-hosted broker.
