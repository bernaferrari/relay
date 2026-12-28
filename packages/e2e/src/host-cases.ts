import type { FleetCaseResults } from "@relay/protocol";
import { fingerprint, type FleetPlan } from "./fleet-plan.js";
import { inspect, type Receipt } from "./fleet-report.js";
import { ensureHost } from "./host-model.js";

type Verdict = ReturnType<typeof inspect>;
const trustworthy = (result: Verdict) => !result.infrastructure && !result.late;

export function verifiedPassCount(result: Verdict) {
  return trustworthy(result) ? result.tests.filter((test) => test.clean).length : undefined;
}

// Project only verified identifiers and counts. Titles, inputs, exceptions,
// local paths, model output and images stay within the private evidence store.
export function publicCases(
  plan: FleetPlan,
  index: number,
  evidence: { receipt: Receipt; report: string },
): FleetCaseResults {
  const shard = plan.shards[index - 1];
  ensureHost(shard && shard.index === index, "Invalid batch.", 404);
  const attempts = new Map<string, { attempts: number; steps: number; failedStep?: number }>();
  const result = inspect(plan, shard, evidence.receipt, Buffer.from(evidence.report, "base64"), {
    capture(rows) {
      for (const row of rows) {
        const steps = row.attempts[0]?.steps ?? [];
        const failed = steps.findIndex((s) => s.status !== "passed" || s.error !== undefined);
        attempts.set(row.id, {
          attempts: row.attempts.length,
          steps: steps.length,
          ...(failed >= 0 && { failedStep: failed + 1 }),
        });
      }
    },
  });
  return {
    tests: result.tests.map((t) => ({
      caseHash: fingerprint(t.id),
      status: !trustworthy(result) ? "blocked" : t.clean ? "passed" : "review",
      durationMs: Math.round(t.durationMs),
      ...attempts.get(t.id)!,
    })),
  };
}
