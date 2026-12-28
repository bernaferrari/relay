import assert from "node:assert/strict";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readCandidates, selectCandidate } from "./repair-candidates.js";

const button = (name: string) => ({ role: "button", name });
const id = (testId: string) => ({ testId });

test("matches a unique spelling or presentation change, preserving the exact replacement", () => {
  const controls = [
    button("Continue"),
    { role: "menuitem", name: "Continuue" },
    id("CONTINUUE"),
    button("Cancel"),
  ];
  assert.equal(selectCandidate(button("Continuue"), controls), "Continue");
  assert.equal(selectCandidate(button("Continuue"), controls.toReversed()), "Continue");
  assert.equal(
    selectCandidate(id("account-continue"), [id("AccountContinue"), button("account-continue")]),
    "AccountContinue",
  );
  assert.equal(selectCandidate(button("ENVIAR"), [button("Enviar")]), "Enviar");
});

test("declines ambiguous, unchanged, cross-kind or weak suggestions", () => {
  const source = button("Continue");
  for (const controls of [
    [button("Continue"), button("Continues")],
    [button("Continues"), button("Continuue")],
    [button("Continues"), button("Continues")],
    [{ role: "menuitem", name: "Continues" }, id("Continues")],
    [button("Cancel")],
  ])
    assert.throws(() => selectCandidate(source, controls));
  for (const [old, next] of [
    ["account-0001", "account-0002"],
    ["Subscribe", "Unsubscribe"],
    ["Increase +", "Increase -"],
    ["pay $20", "pay $10"],
    ["Log in", "Log out"],
  ])
    assert.throws(() => selectCandidate(id(old), [id(next)]), /No close match/);
});

test("candidate files reject unknown fields, unsafe text, links and excessive input without echoing labels", async () => {
  const dir = await mkdtemp(join(tmpdir(), "relay-repair-input-"));
  try {
    const file = join(dir, "controls.json");
    const values = [button("Continue"), id("next")];
    await writeFile(file, JSON.stringify(values));
    assert.deepEqual(await readCandidates(file), values);
    await writeFile(file, '[{"testId":private}]');
    await assert.rejects(readCandidates(file), /Expected a UTF-8 JSON file/);
    const link = join(dir, "link");
    await symlink(file, link);
    await assert.rejects(readCandidates(link));
    for (const payload of [
      null,
      [],
      [null],
      [{}],
      [{ ...button("private"), extra: "private" }],
      [{ ...button("private"), ...id("private") }],
      [button("private\ncode")],
      [id("private\u202e")],
      [id(" private")],
      Array(257).fill(id("private")),
      Array(256).fill(button("x".repeat(256))),
    ]) {
      await writeFile(file, JSON.stringify(payload));
      await assert.rejects(readCandidates(file), (e: Error) => !e.message.includes("private"));
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
