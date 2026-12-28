# Run tests across phones

Start with one Relay server, a dedicated test account and distinct targets. Connect [Android devices](../packages/site/content/docs/devices/android.mdx) or [iPhones](../packages/site/content/docs/devices/ios.mdx) and confirm each target can be controlled. Run a short test on each one before planning a batch.

## Choose what runs together

Each phone runs one job at a time. Jobs for different phones can overlap. For a busy host, set `RELAY_ANDROID_HOST_CAPACITY` and `RELAY_IOS_HOST_CAPACITY` before starting the server. A value of `2` for each allows up to two jobs per platform on that host. Pick limits using measurements from your own hardware.

Check the device pool and campaign capacity before dispatch. Relay checks readiness and active leases for each serial across pools. A busy device from another project stays unavailable without exposing the owner's identity. A capacity estimate cannot predict how long a person will take to complete a challenge.

## Automate SMS in a staging app

Use **Automatic** when your team controls the staging backend and has a dedicated Android receiver with Google Play services. A test can drive a separate phone, a browser or a desktop app. The backend requests a fresh test challenge and sends the broker's exact message via your test SMS provider. The receiver confirms that the matching message arrived. Relay enters the broker's original synthetic code once, then requires a visible signed-in control.

1. Follow the [self-hosted lab setup](../packages/qa-lab/README.md) to connect the staging backend, the [Android receiver](../tools/qa-receiver/README.md) and each Relay worker to one broker.
2. In a saved test, select the action that requests verification. Choose **Add step → Phone verification → Automatic**.
3. Enter the public receiver alias, the exact accessible name of one editable code field and the label of the submit button. Leave submit blank if the app submits on entry. Choose a distinct control visible only after sign-in. Avoid segmented forms that expose six separate inputs.
4. Save and run the test. Automated jobs never wait for a manual resume. Relay checks receiver readiness before starting the app and waits up to two minutes for delivery. A stale signed-in screen, duplicate fields, lost reservation, rejected code or missing signed-in control fails the run. Check the phone and login session before starting a new one.

For desktop projects, use [the E2E helper](../packages/e2e/examples/desktop-lab/README.md) around the request, entry and signed-in check. Both paths coordinate through the same broker. You can try the desktop flow without an SMS provider with `pnpm test:e2e:qa-lab`.

## Verify with an operator

Choose a dedicated test phone for receiving messages. In Operator mode it can stay disconnected from Relay. Keep it out of the automation pool so tests and recordings cannot access its messages. Use one public alias per receiver, for example `lab-west`. Everyone who shares that phone must use the same alias.

1. In the Relay test editor, select the step that requests verification. Choose **Add step → Phone verification → Operator**.
2. Enter the receiver alias and the accessibility label of a control visible only after a successful sign-in. Use a stable label such as **Account home**. Save the test.
3. Run the test. The job reserves the alias before its first action. When it pauses, read the SMS on the named phone and enter the code directly in the app under test.
4. After sign-in, select **Continue test** in Relay. Relay checks for the signed-in control. A missing control fails the check. A new phone step waits up to two minutes for a person.

Use public labels only. The phone alias starts with a lowercase letter and accepts lowercase letters, hyphens and up to three digits total, with a maximum length of 48 characters. Keep codes, numbers and private account details out of test data, control labels and messages.

| Job          | Primary device | Verification phone | Scheduling                        |
| ------------ | -------------- | ------------------ | --------------------------------- |
| Sign in      | Android A      | `lab-west`         | Starts when both are free         |
| Sign in      | iPhone B       | `lab-west`         | Waits for the first job to finish |
| Sign in      | iPhone C       | `lab-east`         | Can run alongside the first job   |
| Check search | Android D      | None               | Can run with either sign-in       |

Relay reserves all receiver aliases in the compiled job together, including those inside branches and reusable tests. The reservation lasts through pauses and verification until the job ends. This can reduce throughput. Keep shared sign-in jobs short. Review interrupted jobs before retrying anything that sends a message. An interrupted physical target can require local recovery. The separate broker reservation expires after 45 seconds without renewal.

## Scope and privacy

- Without a broker, saved jobs coordinate only on their local Relay server. Assign each receiver to a single host in this configuration. With a broker, configure **every** host using that receiver, including those running operator checks. Keep each SQLite database on local storage.
- A receiver alias is a public name. Keep the mapping from a test account to a lab number on the staging backend. The Android app never reads an inbox or forwards a code. Ordinary third-party sign-ins still need an operator.
- Relay hides the run preview while waiting and disables continuous evidence collection for these jobs. It skips automatic screenshots and UI trees at the checkpoint. Explicit captures and other steps still run. Keep sensitive screens out of recorded steps and external capture tools.
- For recurring suites, isolate SMS coverage from tests that can start with an approved test session. Measure receiver wait time separately from test execution.
