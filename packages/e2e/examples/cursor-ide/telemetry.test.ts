import assert from "node:assert/strict";
import { test } from "node:test";
import { challenge } from "./telemetry.ts";

test("the first valid sample wins, later valid duplicates are counted and bad-only IDs are missing", () => {
  const { prompt, answer } = challenge("1234ABC0");
  assert.equal(answer, "Run 1234ABC0 kept 4 missing 43,45 duplicates 1 sum 58");
  assert.match(
    prompt,
    /42\/14\/OK 40\/10\/OK 41\/87\/BAD 42\/99\/OK 44\/18\/OK 41\/16\/OK 45\/7\/BAD/,
  );
  assert.match(prompt, /^[ -~]+$/);
  assert.equal(prompt.includes(answer), false);
});

test("the run ID changes a reading and the independently computed total", () => {
  const run = challenge("1234ABCF");
  assert.deepEqual(run, challenge("1234ABCF"));
  assert.match(run.prompt, /40\/25\/OK/);
  assert.equal(run.answer, "Run 1234ABCF kept 4 missing 43,45 duplicates 1 sum 73");
});

test("only an eight-digit uppercase hex ID can enter the prompt", () => {
  for (const invalid of ["", "1234567", "123456789", "1234abcd", "ABCDEFGH", "01234567\n"]) {
    assert.throws(() => challenge(invalid), /uppercase hex/);
  }
});
