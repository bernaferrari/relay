import { JobRegistry } from "../job/job-registry.js";
import type { TestJob } from "./session-contract.js";
import { publish } from "../collaboration/events.js";
import { visualEvidenceAllowed } from "../evidence/redaction.js";
import { writeFramePng } from "../run/run-store.js";
import type { Glyph, TraceFrameRef } from "../trace/trace.js";

const MAX_JOBS = 100;
export const jobRegistry = new JobRegistry<TestJob>(MAX_JOBS);
export function listJobs(limit = 50): TestJob[] {
  return jobRegistry.list(limit);
}

export function getJob(id: string): TestJob | undefined {
  return jobRegistry.get(id);
}
export function getActiveJobs(): TestJob[] {
  return jobRegistry
    .listAll()
    .filter((job) => ["queued", "running", "paused"].includes(job.status));
}

export function getActiveJob(targetId?: string): TestJob | null {
  const occupying = getActiveJobs();
  if (!targetId) return occupying.find((job) => job.status === "running") ?? occupying[0] ?? null;
  return occupying.find((job) => (job.browserTargetId ?? job.serial) === targetId) ?? null;
}

/** Attach a live screenshot (base64) to the active or given job + primary step. */
export async function attachJobFrame(opts: {
  jobId?: string;
  base64: string;
  caption: string;
  mime?: string;
}): Promise<TraceFrameRef | null> {
  if (!visualEvidenceAllowed()) return null;
  const job = opts.jobId ? jobRegistry.get(opts.jobId) : getActiveJob();
  if (!job) return null;
  const frame = await writeFramePng(job, opts.base64, opts.caption);
  const step = job.steps[job.steps.length - 1];
  if (step) {
    step.frames.push({ ...frame, base64: undefined });
    if (!step.glyphs.includes("shot")) {
      step.glyphs = [...step.glyphs, "shot" as Glyph].slice(0, 6);
    }
    const previous = step.actions?.at(-1);
    if (previous?.kind !== "shot" || frame.capturedAt - previous.at >= 250) {
      step.actions = [...(step.actions ?? []), { kind: "shot" as Glyph, at: frame.capturedAt }];
    }
  }
  publish({
    type: "job.frame",
    at: frame.capturedAt,
    jobId: job.id,
    frame: { ...frame },
  });
  return frame;
}
