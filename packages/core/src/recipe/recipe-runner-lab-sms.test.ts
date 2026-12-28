import assert from "node:assert/strict";
import test from "node:test";
import { deviceTestDouble } from "@relay/core/testing";
import type { LabLease } from "@relay/qa-lab";
import type { SnapshotNode } from "../device/device.js";
import { JobCancelledError } from "../execution/control.js";
import { runWithTargetContext } from "../target/target-context.js";
import { enterLabSms } from "./recipe-runner-lab-sms.js";

const fields = { fieldLabel: "Test code", submitLabel: "Verify" };
const proof = { label: "Account home" };
const code = "001203";
const input: SnapshotNode = {
  label: fields.fieldLabel,
  identifier: "test-code",
  type: "XCUIElementTypeSecureTextField",
  enabled: true,
  visibleToUser: true,
  hittable: true,
  rect: { x: 20, y: 100, width: 240, height: 54 },
};
const button: SnapshotNode = {
  label: fields.submitLabel,
  identifier: "send",
  type: "XCUIElementTypeButton",
  enabled: true,
  visibleToUser: true,
  hittable: true,
  rect: { x: 20, y: 170, width: 240, height: 54 },
};

function phone(platform: "ios" | "android", tree: (filled: boolean) => SnapshotNode[]) {
  const actions: string[] = [];
  let active = true;
  const lease: LabLease = {
    reservationId: "test-reservation",
    assertActive: () => {
      if (!active) throw Error("Lost test reservation.");
    },
    enter: async (alias, fill) => {
      assert.equal(alias, "lab-west");
      await fill(code);
    },
  };
  const device = deviceTestDouble({
    capture: { snapshot: async () => ({ nodes: tree(actions.includes("fill")) }) },
    interactions: {
      fill: async (event: { selector: string; text: string; platform: string }) => {
        assert.equal(event.platform, "ios");
        assert.equal(event.selector, 'id="test-code"');
        assert.equal(event.text, code);
        actions.push("fill");
      },
      press: async (event: { selector: string }) => {
        assert.equal(event.selector, 'id="send"');
        actions.push("submit");
      },
    },
    command: {
      clipboard: async (event: { action: string; text?: string; platform: string }) => {
        assert.equal(event.platform, "android");
        if (event.action === "read") return { action: "read", text: "" };
        assert.equal(event.action, "write");
        assert.equal(event.text, code);
        actions.push("write");
        // Abort at the test double before Relay could request a host paste.
        throw new JobCancelledError();
      },
    },
  });
  return {
    actions,
    lose: () => {
      active = false;
    },
    run: (submit = true, timeoutMs = 1000) =>
      runWithTargetContext(
        // Provider context keeps both platforms on the simulated SDK facade.
        { kind: "cloud", provider: "fixture", sessionId: "lab-target", platform },
        () =>
          enterLabSms(
            device,
            "test-job",
            lease,
            "lab-west",
            submit ? fields : { fieldLabel: fields.fieldLabel },
            proof,
            timeoutMs,
          ),
      ),
  };
}

test("iOS enters a leading-zero fixture once and resolves the newly visible submit button", async () => {
  const target = phone("ios", (filled) =>
    filled
      ? [button, { label: fields.submitLabel, type: "StaticText" }]
      : [input, { ...input, visibleToUser: false }],
  );
  await target.run();
  assert.deepEqual(target.actions, ["fill", "submit"]);
});

test("iOS auto-submit fields do not dispatch an extra press", async () => {
  const target = phone("ios", (filled) => (filled ? [proof] : [input]));
  await target.run(false);
  assert.deepEqual(target.actions, ["fill"]);
});

test("Android selects only the focused editable and cancellation stops before paste or submit", async () => {
  const target = phone("android", () => [
    { label: fields.fieldLabel, type: "android.widget.TextView" },
    {
      ...input,
      identifier: "example.qa:id/test_code",
      type: "android.widget.EditText",
      value: "",
      focused: true,
    },
    button,
  ]);
  await assert.rejects(target.run(), JobCancelledError);
  assert.deepEqual(target.actions, ["write"]);
});

test("a wrong role, duplicate editables or a stale signed-in proof never permit entry", async () => {
  for (const nodes of [
    [
      { ...input, type: "StaticText" },
      { ...input, label: "Another field", focused: true },
    ],
    [input, { ...input, identifier: "second-code" }],
    [input, proof],
  ]) {
    const target = phone("ios", () => nodes);
    await assert.rejects(target.run(true, 100));
    assert.deepEqual(target.actions, []);
  }
});

test("loss of ownership while observing either control stops the next mutation", async () => {
  for (const afterEntry of [false, true]) {
    const target = phone("ios", (filled) => {
      if (filled === afterEntry) target.lose();
      return [input, button];
    });
    await assert.rejects(target.run(), /Lost test reservation/);
    assert.deepEqual(target.actions, afterEntry ? ["fill"] : []);
  }
});
