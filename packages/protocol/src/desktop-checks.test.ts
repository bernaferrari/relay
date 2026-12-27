import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { desktopEventSchema, macTestSchema, type MacTest } from "./desktop-recording.js";
import { desktopCuaSource, desktopTestSource } from "./desktop-replay.js";

const spec: MacTest = {
  app: "org.example.editor",
  title: "New draft",
  role: "text",
  label: "Saved",
  scope: "Document",
  steps: [
    { kind: "click", target: { by: "button", label: "Sign in" } },
    { kind: "check", role: "button", label: "New", timeoutMs: 300000 },
    { kind: "click", target: { by: "button", label: "New" } },
    { kind: "click", target: { by: "textbox", label: "Title" } },
    { kind: "input", text: "A new draft" },
    { kind: "check", role: "text", label: "Saved", scope: "Document", state: "hidden" },
    { kind: "click", target: { by: "button", label: "Save" } },
  ],
};
test("generation depends on reviewed steps alone and guards against a draft echo", () => {
  const code = desktopTestSource(spec);
  assert.equal(
    code,
    desktopTestSource({ ...spec, app: "/Applications/Another.app", isolatedProfile: true }),
  );
  assert(code.includes('test("New draft"'));
  assert(code.includes("toBeVisible({ timeout: 300000 })"));
  assert(
    code.includes(
      'getByRole("group", "Document", { exact: true }).getByText("Saved", { exact: true })',
    ),
  );
  assert(code.includes("toBeHidden()"));
  assert(code.includes('toHaveValue("")'));
  assert(code.includes('toHaveValue("A new draft")'));
  assert.equal(code.match(/\.fill\(/g)?.length, 1);
  assert.equal(code.match(/"Save"/g)?.length, 1);
  assert(!code.includes("keyboard.type"));
  assert.throws(() => desktopCuaSource({ ...spec, isolatedProfile: true }), /isolate/);
});
test("capture may suggest a profile, never supply checks or example text", () => {
  assert(desktopEventSchema.safeParse({ kind: "recording", chromium: true }).success);
  assert(!desktopEventSchema.safeParse({ kind: "step", step: spec.steps![1] }).success);
  for (const timeoutMs of [0, 500, 300001])
    assert(
      !macTestSchema.safeParse({ ...spec, steps: [{ ...spec.steps![1], timeoutMs }] }).success,
    );
  assert(!macTestSchema.safeParse({ ...spec, title: "x".repeat(101) }).success);
});
test("a notification outside the requested group cannot pass a scoped CUA check", async () => {
  const run = (tree: string) =>
    runInNewContext("(async()=>{" + desktopCuaSource({ ...spec, steps: undefined }) + "})()", {
      cua: { getApp: async () => ({ getAXState: () => tree }) },
    });
  await run("1 container Document\n  2 text Saved\n3 text Saved");
  await assert.rejects(run("1 container Document\n  2 text Draft\n3 text Saved"), /found 0/);
  await assert.rejects(run("1 text Saved"), /Expected one group/);
});
