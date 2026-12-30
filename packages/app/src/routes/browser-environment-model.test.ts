import { expect, it } from "vitest";
import {
  browserReadinessProblem,
  browserSignIns,
  setupDestination,
} from "./browser-environment-model";

it("chooses the newest unrevoked sign-in and preserves audit order", () => {
  const older = { createdAt: 1 },
    current = { createdAt: 2 },
    revoked = { createdAt: 4, revokedAt: 6 };
  const fixtures = [older, revoked, current];
  expect(browserSignIns(fixtures)).toEqual({ current, previous: [older, revoked] });
  expect(fixtures).toEqual([older, revoked, current]);
  expect(browserSignIns([revoked])).toEqual({ current: undefined, previous: [revoked] });
});
it("prioritizes failure over a warning and explains a refused connection", () => {
  const warning = { status: "warning", message: "Retry" };
  expect(browserReadinessProblem([warning])).toBe("Retry");
  expect(
    browserReadinessProblem([warning, { status: "fail", message: "ERR_CONNECTION_REFUSED" }]),
  ).toContain("Start the app");
});
it("restores the original recording or run destination", () => {
  expect(
    setupDestination({
      kind: "record-test",
      returnTo: "/tests/new",
      appId: "shop",
      targetId: "guest",
    }),
  ).toEqual({ to: "/tests/new", search: { app: "shop", target: "guest" } });
  expect(setupDestination({ kind: "run-setup", returnTo: "/tests", testId: "login" })).toEqual({
    to: "/tests/$testId",
    params: { testId: "login" },
    search: { setup: "run" },
  });
});
