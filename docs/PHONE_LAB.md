# Run tests across phones

Start with one Relay server, a dedicated test account and distinct targets. Connect [Android devices](../packages/site/content/docs/devices/android.mdx) or [iPhones](../packages/site/content/docs/devices/ios.mdx) and confirm each target can be controlled. Run a short test on each one before planning a batch.

## Choose what runs together

Each phone runs one job at a time. Jobs for different phones can overlap. For a busy host, set `RELAY_ANDROID_HOST_CAPACITY` and `RELAY_IOS_HOST_CAPACITY` before starting the server. A value of `2` for each allows up to two jobs per platform on that host. Pick limits using measurements from your own hardware.

Check the device pool and campaign capacity before dispatch. Relay checks readiness and active leases for each serial across pools. A busy device from another project stays unavailable without exposing the owner's identity. A capacity estimate cannot predict how long a person will take to complete a challenge.

## Share a phone that receives SMS

Choose a dedicated test phone for receiving messages. It can stay disconnected from Relay. Keep it out of the automation pool so tests and recordings cannot access its messages. Use one public alias per receiver, for example `lab-west`. Everyone who shares that phone must use the same alias.

1. In the Relay test editor, select the step that requests verification. Choose **Add step → Phone verification**.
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

Relay reserves all receiver aliases in the compiled job together, including those inside branches and reusable tests. The reservation lasts through pauses and verification until the job ends. This can reduce throughput. Keep shared sign-in jobs short. Review interrupted jobs before retrying anything that sends a message. A physical target interrupted during execution holds its reservations until recovery.

## Scope and privacy

- The alias coordinates saved Relay jobs on one server. Worker processes sharing its local assignment database also reject conflicting claims before taking action. Independent hosts have separate databases. Assign each receiver to one host. Keep SQLite local.
- The alias does not identify a connected serial, control the receiving phone, read SMS, or tie a number to an account. This checkpoint needs a person. It applies to saved Relay tests. The separate desktop E2E fleet has its own scheduler.
- Relay hides the run preview while waiting and disables continuous evidence collection for these jobs. It skips automatic screenshots and UI trees at the checkpoint. Explicit captures and other steps still run. Keep sensitive screens out of recorded steps and external capture tools.
- For frequent unattended suites, keep a small attended sign-in test separate from tests that can start with an approved test session or a dedicated non-production authentication fixture. Measure sign-in and operator wait time separately from test execution.
