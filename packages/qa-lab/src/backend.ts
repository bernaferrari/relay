import { isVerificationPhoneAlias } from "@relay/protocol/qa-lab";
import { post, privateConfig, validateWorker } from "./client.js";
import { labMessage } from "./envelope.js";

export type LabBackendConfig = { url: string; token: string };
export type LabChallengeRequest = { alias: string; reservationId: string; requestId: string };
export type LabChallenge = { code: string; message: string; expiresAt: number };

function hasKeys(value: unknown, ...keys: string[]) {
  return (
    !!value &&
    typeof value === "object" &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

function credentials(config: unknown): LabBackendConfig {
  if (!hasKeys(config, "token", "url")) {
    throw Error("Expected a staging backend URL and token.");
  }
  const { url, token } = validateWorker(config);
  return { url, token };
}

export async function readLabBackend(path: string): Promise<LabBackendConfig> {
  return credentials(await privateConfig(path));
}

function validId(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value);
}

// The app-specific message is the only text a staging adapter may forward.
// Treat any unexpected payload as an error and keep it out of diagnostics.
function challengeReply(alias: string, data: Record<string, unknown>): LabChallenge {
  const { code, message, expiresAt } = data;
  const now = Date.now();
  const nonce = typeof message === "string" ? message.split(" ")[4] : undefined;
  const appHash = typeof message === "string" ? message.split("\n")[1] : undefined;
  if (
    !hasKeys(data, "code", "message", "expiresAt") ||
    typeof message !== "string" ||
    !nonce ||
    !/^[a-f0-9]{32}$/.test(nonce) ||
    !appHash ||
    !/^[a-zA-Z0-9+/]{11}$/.test(appHash) ||
    typeof code !== "string" ||
    !/^\d{6}$/.test(code) ||
    message !== labMessage(alias, nonce, code, appHash) ||
    typeof expiresAt !== "number" ||
    !Number.isSafeInteger(expiresAt) ||
    expiresAt <= now ||
    // Two minutes plus 30 seconds for clock skew between broker and backend.
    expiresAt > now + 150000
  )
    throw Error("Invalid or expired QA lab challenge.");
  return { code, message, expiresAt };
}

/** Server-only helper for allowlisted staging accounts. Resolve the alias from
 * the test account, then capture the reservation inside the initial sign-in
 * request and keep it with that session. A delayed sender must use this same
 * ID even if a different worker has since acquired the phone. */
export function createLabBackend(config: LabBackendConfig) {
  const auth = credentials(config);
  return {
    async reservation(alias: string): Promise<string> {
      if (!isVerificationPhoneAlias(alias)) throw Error("Expected a public test phone alias.");
      const { status, data } = await post(auth, "reservation", { alias });
      if (status !== 200 || !hasKeys(data, "reservationId") || !validId(data.reservationId))
        throw Error("Invalid QA lab reservation.");
      return data.reservationId;
    },
    async challenge(input: LabChallengeRequest): Promise<LabChallenge> {
      if (!hasKeys(input, "alias", "requestId", "reservationId"))
        throw Error("Expected a test phone alias, reservation ID and request ID.");
      const { alias, reservationId, requestId } = input;
      if (!isVerificationPhoneAlias(alias) || !validId(reservationId) || !validId(requestId))
        throw Error("Invalid QA lab challenge request.");
      const { status, data } = await post(auth, "challenge", { alias, reservationId, requestId });
      if (status !== 200) throw Error("Unexpected QA lab challenge response.");
      return challengeReply(alias, data);
    },
  };
}
