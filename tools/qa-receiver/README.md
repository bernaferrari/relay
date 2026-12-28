# Relay QA Receiver for Android

Use a dedicated Android phone to confirm arrival of a synthetic staging SMS. One phone can serve tests on several Macs through a shared [QA lab broker](../../packages/qa-lab). Each receiver has its own alias, test number and receiver token. The test target can be a separate device.

The phone checks the entire test message for transmission errors and posts only the alias and one-time receipt ID. The broker creates the test fixture and releases it to the authorized worker after a matching receipt. The companion has no SMS, notification or accessibility permissions. It cannot inspect an inbox, relay a login code or process arbitrary authentication messages.

## Build and verify the app

Use Android 9 or newer with current Google Play services and a SIM that can receive lab messages. Build this standalone Gradle project with Android SDK Platform 37.2, Build Tools 36.0.0, Gradle 9.9.3 and a compatible JDK. The following commands were tested on macOS with JDK 27. Source compatibility is Java 17.

From the Relay repository root, run

```sh
export ANDROID_HOME="$HOME/Library/Android/sdk"
gradle -p tools/qa-receiver testDebugUnitTest lintDebug assembleDebug
APK="tools/qa-receiver/build/outputs/apk/debug/relay-qa-receiver-debug.apk"
APP_HASH="$(tools/qa-receiver/app-hash.sh "$APK")"
```

Tests use synthetic strings and a local HTTP test server. They require no phone or SMS. The helper runs `apksigner verify`, checks the package ID and derives the public [SMS Retriever app hash](https://developers.google.com/identity/sms-retriever/verify) from the single public signing certificate. It requires Bash, OpenSSL and xxd. Set `BUILD_TOOLS_VERSION` if your copy of the Android build tools is in another version directory.

For shared labs, build `assembleRelease` and [sign the APK](https://developer.android.com/studio/publish/app-signing) with a protected, stable lab signing key. Use that final signed APK for **both** the hash command and installation. The debug APK is for isolated development. Debug signing keys often differ across Macs. Recompute the hash whenever the package or signing certificate changes.

## Connect the receiver

1. Set `SERIAL` to your dedicated phone's ADB serial. Install the verified APK and open **Relay QA Receiver**.

   ```sh
   "$ANDROID_HOME/platform-tools/adb" -s "$SERIAL" install -r "$APK"
   ```

2. Compare **Installed app hash** on the phone with the 11 characters from the trusted APK. A mismatch means a different package or signer. Resolve the difference before provisioning. The hash routes messages to an application. It is public and does not identify the SMS sender.

3. On the broker Mac, create a new private directory outside the checkout. Replace the example URL with your HTTPS origin. The certificate must chain to a trusted Android system root. Configure the HTTPS reverse proxy to forward to the broker on `127.0.0.1:8787` without logging credentials or request bodies.

   ```sh
   LAB="$HOME/relay-qa-lab"
   pnpm qa:lab init --alias lab-west --app-hash "$APP_HASH" --dir "$LAB" --url https://lab.example.test
   pnpm qa:lab serve --config "$LAB/broker.json"
   ```

   For more phones, repeat `--alias` in the same init command. Use the same signed APK for these phones. Add `--workers 5` for five independent worker credentials. Use one broker and its local database for all Macs. Give each worker only its own configuration.

4. Use the private `receiver-lab-west.json` on the provisioning Mac to enter **Broker origin**, **Test phone alias** and **Receiver token** on the phone. Use a trusted input method. Keep all private configuration files off the phone. Never paste a backend or worker token into the receiver. Public aliases start with a lowercase letter, use only lowercase ASCII letters, digits and hyphens, and allow at most 48 characters and three digits total.

5. Tap **Start listening** and wait for both **Listening on lab-west** and **Broker connected** before triggering a staging test. The first status confirms the Play services listener is active. The second confirms the broker accepted this phone's credentials. Keep the app visible, powered and unlocked. Use **Stop and clear token** to end the session. Backgrounding, rotating or restarting the app also ends the session. An operator must provision it again after a restart.

For an isolated USB development setup, omit `--url` when initializing the lab and run the following on the broker Mac. Select `http://127.0.0.1:8787` on the receiver. Re-establish the reverse tunnel after USB reconnects. Remove it when finished with `adb -s "$SERIAL" reverse --remove tcp:8787`.

```sh
"$ANDROID_HOME/platform-tools/adb" -s "$SERIAL" reverse tcp:8787 tcp:8787
```

The app requires HTTPS everywhere except the literal IPv4 loopback address. The APK targets API 36 and requests only Internet access. An upgrade to target 37 requires evaluating Android's [local network permission](https://developer.android.com/privacy-and-security/local-network-permission) for private broker addresses.

## Delivery contract and recovery

While SMS Retriever is armed and the app is in the foreground, the phone immediately sends an authenticated `POST /v1/ready` with only `{"alias":"lab-west"}` and repeats every ten seconds. The broker marks the phone ready for 30 seconds after each successful check. The app cancels these requests when paused, rearming or stopped. After a stop, allow up to 30 seconds for readiness to expire on the broker. A slow readiness check runs independently from receipt delivery.

The staging sender must preserve the broker's exact two-line ASCII message, with a single LF and no final newline.

```text
Relay QA v1 <alias> <32 lowercase hex characters> <six synthetic digits> <8 lowercase hex characters>
<11-character app hash>
```

The last field on line one is the zero-padded eight-character hexadecimal CRC32 of the ASCII bytes from the initial `R` through the last fixture digit, inclusive. This detects accidental changes to the alias, receipt ID or fixture. The checksum provides no sender authentication. The broker still verifies the receiver credential, active reservation and single-use receipt ID.

[Google SMS Retriever](https://developers.google.com/identity/sms-retriever/request) supplies an app-addressed message for a single listening window of up to five minutes. The receiver requires the Play services sender permission, validates the entire message including the configured alias and installed app hash, and rearms after each message or timeout. Invalid messages produce no receipt. The six digits are never captured as a field. Neither the digits nor the checksum leave the phone through this app.

A valid receipt results in an authenticated `POST /v1/receipt` with JSON fields `alias` and `nonce`. Any 2xx response confirms delivery. Network errors, 429 and 5xx can trigger up to three total attempts within ten seconds. Redirects and other 4xx responses are rejected. Failed or interrupted deliveries are never spooled to disk.

- **Readiness refused** — Check the HTTPS origin, alias and per-phone token. Verify your reverse proxy forwards `/v1/ready` and the broker returns HTTP 200 with `{"ok":true}`.
- **No delivery** — Verify the phone's test number, the APK hash and exact message formatting. Check that the app is still listening. Retry with a fresh challenge.
- **Receipt refused** — Verify the per-alias token and current reservation. A duplicate or expired receipt is rejected. Check the worker's result before rerunning.
- **Broker unavailable** — Check TLS trust, network reachability or the USB reverse tunnel. The listener continues accepting fresh deliveries.
- **Listener stopped** — Update Google Play services and start a new session. A device without Google Play services cannot use this receiver.

The app does not persist tokens, messages or receipts. Android's system SMS app and the carrier can retain messages independently. Keep this phone and number dedicated to isolated lab traffic.
