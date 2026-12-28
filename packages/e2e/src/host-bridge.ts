// Only the coordinator HTTP client belongs in the Relay server bundle.
// Keep this independent of runner, storage and scheduling imports.
import { privateConfig } from "@relay/qa-lab";

export class HostError extends Error {
  constructor(
    message: string,
    readonly status = 409,
  ) {
    super(message);
  }
}
export function ensureHost(
  value: unknown,
  message = "Invalid coordinator request.",
  status = 400,
): asserts value {
  if (!value) throw new HostError(message, status);
}

export type HostCredentials = { url: string; token: string };
export const validToken = (v: unknown) =>
  typeof v === "string" && /^[a-zA-Z0-9_-]{43,128}$/.test(v);
export function validateCredentials(config: HostCredentials) {
  ensureHost(
    config &&
      typeof config.url === "string" &&
      validToken(config.token) &&
      Object.keys(config).length === 2,
    "Expected an operator, viewer or worker file.",
  );
  const url = URL.parse(config.url);
  ensureHost(
    url &&
      (config.url === url.origin || config.url === url.origin + "/") &&
      (url.protocol === "https:" ||
        (url.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(url.hostname))),
    "Use an HTTPS coordinator origin or loopback HTTP.",
  );
  return { url: url.origin, token: config.token };
}
export async function readCredentials(file: string) {
  return validateCredentials((await privateConfig(file)) as HostCredentials);
}

export function hostTransport<Request extends { action: string }>(
  input: HostCredentials,
  maxBytes: number,
) {
  const { url, token } = validateCredentials(input);
  return async <T>(request: Request, signal?: AbortSignal): Promise<T> => {
    ensureHost(/^[a-z]+$/.test(request.action));
    const timeout = AbortSignal.timeout(
      ["finish", "evidence"].includes(request.action) ? 30000 : 10000,
    );
    const abort = signal ? AbortSignal.any([timeout, signal]) : timeout;
    try {
      const response = await fetch(url + "/v1/" + request.action, {
        method: "POST",
        headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        body: JSON.stringify(request),
        redirect: "error",
        signal: abort,
        cache: "no-store",
      });
      const reader = response.body?.getReader();
      if (!reader) throw Error();
      const chunks: Buffer[] = [];
      let length = 0;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        length += value.length;
        if (length > maxBytes) {
          await reader.cancel();
          throw Error();
        }
        chunks.push(Buffer.from(value));
      }
      const result = JSON.parse(Buffer.concat(chunks).toString());
      if (!response.ok)
        throw new HostError(
          typeof result.error === "string" && result.error.length <= 200
            ? result.error
            : "Request denied.",
          response.status,
        );
      if (response.status !== 200 || !result || typeof result !== "object") throw Error();
      return result as T;
    } catch (e) {
      signal?.throwIfAborted();
      if (e instanceof HostError) throw e;
      throw new HostError(
        "Coordinator request failed. Check connectivity and status before retrying.",
        503,
      );
    }
  };
}
