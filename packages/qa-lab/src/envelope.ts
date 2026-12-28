import { crc32 } from "node:zlib";

/** The handset checks for transmission errors locally. Only the random
 * receipt ID leaves it. This checksum is not an authentication mechanism. */
export function labMessage(alias: string, nonce: string, code: string, appHash: string) {
  const prefix = `Relay QA v1 ${alias} ${nonce} ${code}`;
  const checksum = crc32(prefix).toString(16).padStart(8, "0");
  return `${prefix} ${checksum}\n${appHash}`;
}
