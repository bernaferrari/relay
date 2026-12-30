import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { readQuarantine } from "./release-policy.js";

const now = 1_800_000_000_000;
const entry = {
  caseId: "case-a",
  owner: "team-desktop",
  reason: "QA-218",
  expiresAt: now + 30 * 86400000,
};

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "relay-policy-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "relay.quarantine.json");
  const put = (entries: unknown[]) => writeFile(path, JSON.stringify({ version: 1, entries }));
  const read = () => readQuarantine(dir, ["case-a", "case-b", "case-c"], now);
  return { dir, path, put, read };
}

test("missing policy has no exceptions, expired history remains visible up to the exact deadline", async (t) => {
  const { put, read } = await fixture(t);
  assert.deepEqual(await read(), []);
  await put([]);
  assert.deepEqual(await read(), []);
  const rows = [
    { ...entry, caseId: "case-b", expiresAt: now - 1 },
    { ...entry, caseId: "case-c", expiresAt: now },
    entry,
  ];
  await put(rows);
  assert.deepEqual(await read(), rows);
  assert.deepEqual(
    (await read()).filter((row) => row.expiresAt > now),
    [entry],
  );
});

test("unknown IDs, wildcard, duplicate or indefinite exceptions reject the entire policy without copying sensitive text", async (t) => {
  const { put, read } = await fixture(t);
  for (const override of [
    { caseId: "*" },
    { caseId: "unknown-sensitive" },
    { caseId: "case-a" },
    { owner: "person@example.com" },
    { owner: "team-" },
    { owner: "team-" + "a".repeat(44) },
    { reason: "private message" },
    { reason: "QA-0" },
    { reason: "*" },
    { expiresAt: entry.expiresAt + 1 },
    { expiresAt: 1.1 },
    { expiresAt: "never" },
    { expiresAt: 0 },
    { expiresAt: null },
    { expiresAt: undefined },
    { extra: true },
  ]) {
    await put([entry, { ...entry, caseId: "case-b", ...override }]);
    await assert.rejects(
      read(),
      (error: Error) => !/(sensitive|private|example\.com|case-a|case-b)/.test(error.message),
    );
  }
});

test("rejects duplicate object keys, oversized files, invalid UTF-8, unexpected versions and non-files", async (t) => {
  const { path, read } = await fixture(t);
  for (const value of [
    "",
    "private message",
    '{"version":2,"entries":[]}',
    '{"version":1,"entries":[],"entries":[]}',
    '{"version":1,"entries":[],"extra":true}',
    JSON.stringify({ version: 1, entries: Array(257).fill(entry) }),
    Buffer.from([0xff]),
    Buffer.alloc(128 * 1024 + 1),
  ]) {
    await writeFile(path, value);
    await assert.rejects(read(), (error: Error) => !error.message.includes("private message"));
  }
  await rm(path);
  await mkdir(path);
  await assert.rejects(read(), /regular UTF-8 file/);
});

test("never follows a policy link, including a dangling link", async (t) => {
  const { dir, path, read } = await fixture(t);
  const target = join(dir, "private.json");
  await symlink(target, path);
  await assert.rejects(read(), /regular UTF-8 file/);
  await writeFile(target, JSON.stringify({ version: 1, entries: [entry] }));
  await assert.rejects(read(), /regular UTF-8 file/);
});
