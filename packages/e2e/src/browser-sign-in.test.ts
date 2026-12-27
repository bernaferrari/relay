import assert from "node:assert/strict";
import { test } from "node:test";
import { approveBrowserSignIn } from "./browser-sign-in.js";

const origin = "https://qa.example.test";
const options = {
  origin,
  handoffUrl: origin + "/approve?code=private-code",
  approveButton: "Continue as Relay QA",
  confirmationText: "Desktop connected",
};

test("rejects an untrusted handoff before loading the test session", async () => {
  for (const [allowed, handoffUrl] of [
    [origin, "http://qa.example.test/approve"],
    [origin, "https://qa.example.test:8080/approve"],
    [origin, "https://qa.example.test.attacker.test/approve"],
    [origin, "https://user:passwd@qa.example.test/approve"],
    [origin, "blob:https://qa.example.test/untrusted"],
    [origin, "invalid"],
    ["http://qa.example.test", "http://qa.example.test/approve"],
    ["null", "file:///approve"],
  ]) {
    let requested = false;
    await assert.rejects(
      approveBrowserSignIn({
        ...options,
        origin: allowed,
        handoffUrl,
        session() {
          requested = true;
          return undefined;
        },
      }),
      /outside the pinned sign-in origin/,
    );
    assert.equal(requested, false);
  }
});

test("missing, malformed and wrong-origin test sessions block without disclosing credentials", async () => {
  for (const session of [
    () => undefined,
    () => {
      throw new Error("private-code");
    },
    () => ({ origin, name: "test", value: "private-code; other=stolen" }),
    () => ({ origin, name: "test\r\nCookie", value: "private-code" }),
    () => ({ origin: "https://other.example.test", name: "test", value: "private-code" }),
  ]) {
    await assert.rejects(approveBrowserSignIn({ ...options, session }), (error: Error) => {
      assert.equal(Reflect.get(error, "code"), "AUTH_CREDENTIAL_UNAVAILABLE");
      assert.doesNotMatch(String(error.stack), /private-code/);
      return true;
    });
  }
});
