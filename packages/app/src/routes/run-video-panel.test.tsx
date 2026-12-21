import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { RunVideoPanel } from "./run-video-panel";
import { projectRunReport } from "../data/run-report-projection";

it("seeks from a step and follows the native playhead without seeking back on selection updates", async () => {
  const report = projectRunReport(
    "scrub",
    {
      steps: [
        { id: "cart", title: "Tap Cart", status: "ok", startedAt: 1100, finishedAt: 1900 },
        { id: "buy", title: "Tap Buy", status: "ok", startedAt: 2200, finishedAt: 3800 },
      ],
      artifacts: [
        { kind: "video-start", capturedAt: 1000, data: { path: "video/run.mp4" } },
        {
          kind: "target-resolution",
          capturedAt: 2400,
          data: {
            point: { x: 75, y: 25 },
            tapAt: 2300,
            viewport: { width: 100, height: 50 },
          },
        },
        {
          kind: "video",
          capturedAt: 4000,
          data: { files: [{ path: "video/run.mp4", bytes: 40 }] },
        },
      ],
    },
    {},
  );
  const video = { ...report.video!, load: async () => new Blob(["video"]) };
  const host = document.createElement("div");
  const selected = vi.fn();
  const render = (index: number) => (
    <RunVideoPanel
      report={report}
      video={video}
      selectedStepIndex={index}
      onSelectStep={selected}
    />
  );
  const mounted = createRoot(host);
  try {
    await act(async () => mounted.render(render(0)));
    const media = host.querySelector("video")!;
    const [cart, buy] = host.querySelectorAll<HTMLButtonElement>("li button");
    Object.defineProperties(media, {
      readyState: { value: 1 },
      videoWidth: { value: 400, configurable: true },
      videoHeight: { value: 200 },
    });
    await act(async () => media.dispatchEvent(new Event("loadedmetadata")));
    expect(media.currentTime).toBe(0.1);
    const move = (time: number) =>
      act(async () => {
        media.currentTime = time;
        media.dispatchEvent(new Event("timeupdate"));
      });
    await move(1.48);
    expect(buy!.getAttribute("aria-current")).toBe("step");
    expect(selected).toHaveBeenLastCalledWith(1);
    await act(async () => mounted.render(render(1)));
    expect(media.currentTime).toBe(1.48);
    const marker = host.querySelector('[aria-label="Recorded tap"]');
    expect(marker?.getAttribute("viewBox")).toBe("0 0 100 50");
    expect(marker?.querySelector("circle")?.getAttribute("cx")).toBe("75");
    await move(2.1);
    expect(host.querySelector('[aria-label="Recorded tap"]')).toBeNull();
    await act(async () => buy!.click());
    expect(media.currentTime).toBe(1.2);
    await move(1.48);
    Object.defineProperty(media, "videoWidth", { value: 100 });
    await move(1.5);
    expect(host.querySelector('[aria-label="Recorded tap"]')).toBeNull();
    await move(1.0);
    expect(host.querySelector("[aria-current]")).toBeNull();
    await move(0.4);
    expect(cart!.getAttribute("aria-current")).toBe("step");
    await act(async () => cart!.click());
    expect(media.currentTime).toBe(0.1);
    expect(report.traceSteps?.map((step) => [step.startedAt, step.finishedAt])).toEqual([
      [1100, 1900],
      [2200, 3800],
    ]);
  } finally {
    await act(async () => mounted.unmount());
  }
});
