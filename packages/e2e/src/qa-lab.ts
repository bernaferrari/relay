import { withLabPhones, type LabOptions } from "@relay/qa-lab";

export {
  withLabPhones,
  readLabWorker,
  labReceivers,
  labStatus,
  type LabLease,
  type LabOptions,
  type LabWorker,
} from "@relay/qa-lab";

/** Acquire before requesting the SMS. The callback gets only a synthetic
 * staging fixture after a matching handset receipt. Require a fresh, positive
 * sign-in transition and keep the lab reservation through the assertion. */
export async function verifyLabSms(
  input: {
    alias: string;
    request: (reservationId: string) => Promise<void>;
    enter: (fixture: string, assertActive: () => void) => Promise<void>;
    signedIn: () => Promise<boolean>;
    timeoutMs?: number;
  },
  options?: LabOptions,
): Promise<void> {
  await withLabPhones(
    [input.alias],
    async (lease) => {
      if (await input.signedIn())
        throw Error("Expected a signed-out target before requesting a test SMS.");
      lease.assertActive();
      await input.request(lease.reservationId);
      await lease.enter(
        input.alias,
        (fixture) => input.enter(fixture, lease.assertActive),
        input.timeoutMs,
      );
      lease.assertActive();
      if ((await input.signedIn()) !== true)
        throw Error("The signed-in control did not appear after the test SMS.");
    },
    { ...options, requireReady: [input.alias] },
  );
}
