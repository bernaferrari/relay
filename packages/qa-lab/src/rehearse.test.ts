import assert from "node:assert/strict";
import { test } from "node:test";
import { rehearse } from "./rehearse.js";

test(
  "isolated worker processes serialize shared phones and run disjoint reservations together",
  { timeout: 30000 },
  async () => {
    assert.deepEqual(await rehearse(), { workers: 2, deliveries: 2, queued: 1, peakActive: 2 });
  },
);
