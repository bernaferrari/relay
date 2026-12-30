import type { FlowStep } from "../model";

export type Pace = "steps" | "1" | "2" | "4";

// A recording contains one outcome per step. Keep unobserved declarations
// out of playback and leave measured gaps between actions unassigned.
export function makeTrack(steps: FlowStep[], pace: Pace) {
  const observed = steps.flatMap((step, index) =>
    ["planned", "skipped", "running"].includes(step.status) ? [] : [{ step, index }],
  );
  const timed =
    observed.length > 0 &&
    observed.every(
      ({ step }) =>
        step.durationMs !== undefined && step.durationMs > 0 && Number.isFinite(step.durationMs),
    );
  let total = 0;
  const clips = observed.map(({ index, step }) => {
    const start = total;
    const span = pace === "steps" || !timed ? 2400 : step.durationMs! / Number(pace);
    total += span;
    return { step, index, start, span };
  });
  return { clips, timed, total };
}

export function position(track: ReturnType<typeof makeTrack>, time: number) {
  const { clips } = track;
  let at = clips.length - 1;
  while (at > 0) {
    const candidate = clips[at];
    if (candidate && candidate.start <= time) break;
    at--;
  }
  const clip = clips[at];
  if (!clip) return;
  const fraction = Math.max(0, Math.min(1, (time - clip.start) / clip.span));
  const elapsed = Math.round(fraction * (clip.step.durationMs ?? 0) * 1e6) / 1e6;
  return { ...clip, at, elapsed, fraction };
}

export function timestamp(ms: number) {
  const tenths = Math.floor(ms / 100);
  const seconds = Math.floor(tenths / 10);
  return (
    Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0") + "." + (tenths % 10)
  );
}
