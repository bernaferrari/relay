import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { loadRedactionPolicy } from "../evidence/redaction.js";
import {
  eventsAfter,
  notifyControlWrite,
  publish,
  runControlWrite,
  subscribe,
  type DeviceEvent,
} from "./events.js";

function controlEventsDb(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE control_events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      at INTEGER NOT NULL,
      project_id TEXT NOT NULL,
      type TEXT NOT NULL,
      resource TEXT,
      resource_id TEXT,
      payload TEXT NOT NULL
    );
  `);
  return db;
}

test("an event cursor ahead of this server epoch is a stream gap", () => {
  const replay = eventsAfter(Number.MAX_SAFE_INTEGER);
  assert.equal(replay.gap, true);
  assert.ok(replay.latestAvailable < Number.MAX_SAFE_INTEGER);
});

test("durable control events are redacted before persistence while dispatch stays local-fidelity", async () => {
  const previousMode = process.env.RELAY_REDACTION_MODE;
  process.env.RELAY_REDACTION_MODE = "off";
  await loadRedactionPolicy();
  const db = controlEventsDb();
  const seen: DeviceEvent[] = [];
  const unsubscribe = subscribe((event) => seen.push(event));
  try {
    const canary = "control-event-secret-canary";
    const resourceId = `https://example.test/resource?token=${canary}`;
    const written = runControlWrite(db, () => {
      publish({
        type: "resource.updated",
        at: 1,
        projectId: "p",
        resource: "variables",
        resourceId,
        revision: 2,
      });
    });
    assert.equal(written.pending.length, 1);
    notifyControlWrite(written.pending);

    const row = db
      .prepare("SELECT resource_id AS resourceId, payload FROM control_events LIMIT 1")
      .get() as { resourceId?: string; payload?: string } | undefined;
    assert.ok(row?.payload);
    assert.equal(row.resourceId, "https://example.test/resource?[REDACTED]");
    assert.equal(row.payload.includes(canary), false);
    const persisted = JSON.parse(row.payload) as {
      payload: { resourceId: string; revision: number };
    };
    assert.equal(persisted.payload.resourceId, "https://example.test/resource?[REDACTED]");
    assert.equal(persisted.payload.revision, 2);

    const dispatched = seen.find((event) => event.payload.type === "resource.updated");
    assert.ok(dispatched);
    assert.equal(JSON.stringify(dispatched).includes(canary), true);
  } finally {
    unsubscribe();
    db.close();
    if (previousMode === undefined) delete process.env.RELAY_REDACTION_MODE;
    else process.env.RELAY_REDACTION_MODE = previousMode;
    await loadRedactionPolicy();
  }
});
