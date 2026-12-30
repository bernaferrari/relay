import type { SetupContinuation } from "../data/setup-continuation";

/** Only the newest unrevoked sign-in is used at launch. Older credentials
 * stay in history, with revoked entries last in the server's audit order. */
export function browserSignIns<T extends { createdAt: number; revokedAt?: number }>(
  fixtures: readonly T[],
) {
  const active = fixtures
    .filter((f) => f.revokedAt === undefined)
    .sort((a, b) => b.createdAt - a.createdAt);
  const [current, ...older] = active;
  return { current, previous: [...older, ...fixtures.filter((f) => f.revokedAt !== undefined)] };
}

export function browserReadinessProblem(checks: readonly { status: string; message?: string }[]) {
  const message =
    checks.find((c) => c.status === "fail")?.message ??
    checks.find((c) => c.status === "warning")?.message;
  if (/ERR_CONNECTION_REFUSED|connection refused/iu.test(message ?? ""))
    return "The app at this browser’s address isn’t running or can’t be reached. Start the app, then choose Check again.";
  return message ?? "Some checks failed. Open the browser and try again.";
}

export function setupDestination(continuation: SetupContinuation) {
  if (continuation.kind === "run-setup")
    return {
      to: "/tests/$testId",
      params: { testId: continuation.testId },
      search: { setup: "run" },
    } as const;
  return {
    to: "/tests/new",
    search: {
      ...(continuation.appId ? { app: continuation.appId } : {}),
      ...(continuation.targetId ? { target: continuation.targetId } : {}),
    },
  } as const;
}
