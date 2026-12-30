import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { session } from "./session.ts";

function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "ide-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return (phase: Parameters<typeof session>[0], id = "1234BEEF", selected: string = phase) =>
    session(phase, { RELAY_IDE_RUN: id, RELAY_IDE_PHASE: selected }, root);
}

test("reject the wrong phase and IDs that could leave the receipt directory", (t) => {
  const open = setup(t);
  assert.throws(() => open("send", "1234BEEF", "create"), /single IDE phase/);
  assert.throws(() => open("create", "../other"), /hex run ID/);
  assert.throws(() => open("create").claim("send"), /Wrong live phase/);
});

test("a partial project creation blocks sending and cannot replay its click", (t) => {
  const open = setup(t);
  const a = open("create");
  const b = open("create");
  assert.throws(a.created, /receipt/);
  a.claim("create");
  assert.throws(() => b.claim("create"), { code: "EEXIST" });
  assert.throws(() => open("create"), /already attempted/);
  assert.throws(() => open("send"), /receipt/);
});

test("an issued request is never repeated, even after a timeout, and readback can repeat", (t) => {
  const open = setup(t);
  const project = open("create");
  project.claim("create");
  project.created();
  assert.throws(() => open("reopen"), /receipt/);
  assert.throws(() => open("send", "00000000"), /receipt/);
  const first = open("send");
  const second = open("send");
  first.claim("send");
  assert.throws(() => second.claim("send"), { code: "EEXIST" });
  assert.throws(() => open("send"), /already attempted/);
  assert.equal(open("reopen").project, project.project);
  assert.equal(open("reopen").project, project.project);
});
