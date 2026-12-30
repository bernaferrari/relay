import { expect, it } from "vitest";
import type { FlowStep } from "../model";
import { makeTrack, position, timestamp } from "./track";

const steps = [
  { label: "Not reached", status: "planned", durationMs: 70 },
  { label: "Open", status: "passed", durationMs: 1200 },
  { label: "Optional", status: "skipped" },
  { label: "Open", status: "failed", durationMs: 400 },
  { label: "In progress", status: "running" },
] as const satisfies readonly FlowStep[];

it("keeps only recorded outcomes and preserves original indices, even for repeated actions", () => {
  const track = makeTrack([...steps], "steps");
  expect(track.timed).toBe(true);
  expect(track.clips).toEqual([
    { index: 1, step: steps[1], start: 0, span: 2400 },
    { index: 3, step: steps[3], start: 2400, span: 2400 },
  ]);
  expect(track.total).toBe(4800);
  expect(position(track, 1200)).toMatchObject({ at: 0, index: 1, fraction: 0.5, elapsed: 600 });
  expect(position(track, 3600)).toMatchObject({ at: 1, index: 3, fraction: 0.5, elapsed: 200 });
});

it.each(["1", "2", "4"] as const)(
  "uses measured time at %s× with half-open boundaries and a stable final frame",
  (rate) => {
    const track = makeTrack([...steps], rate);
    const split = 1200 / Number(rate);
    expect(track.total).toBe(1600 / Number(rate));
    expect(position(track, -10)).toMatchObject({ index: 1, fraction: 0, elapsed: 0 });
    expect(position(track, split - 0.1)?.index).toBe(1);
    expect(position(track, split)).toMatchObject({ index: 3, fraction: 0, elapsed: 0 });
    expect(position(track, split + 100 / Number(rate))).toMatchObject({
      index: 3,
      fraction: 0.25,
      elapsed: 100,
    });
    expect(position(track, track.total)).toMatchObject({ index: 3, fraction: 1, elapsed: 400 });
    expect(position(track, track.total + 90)).toMatchObject({
      index: 3,
      fraction: 1,
      elapsed: 400,
    });
  },
);

it("does not assign measured pacing to partial, zero or invalid timing", () => {
  for (const durationMs of [undefined, 0, -10, Infinity, NaN]) {
    const track = makeTrack([steps[1], { ...steps[3], durationMs }], "4");
    expect(track.timed).toBe(false);
    expect(track.total).toBe(4800);
    expect(track.clips.map((clip) => clip.span)).toEqual([2400, 2400]);
  }
  const empty = makeTrack([steps[0], steps[2], steps[4]], "1");
  expect(empty).toEqual({ clips: [], timed: false, total: 0 });
  expect(position(empty, 0)).toBeUndefined();
});

it("shows tenths without rounding the cursor ahead of recorded time", () => {
  expect([0, 99, 100, 999, 1000, 59999, 60000, 3600100].map(timestamp)).toEqual([
    "0:00.0",
    "0:00.0",
    "0:00.1",
    "0:00.9",
    "0:01.0",
    "0:59.9",
    "1:00.0",
    "60:00.1",
  ]);
});
