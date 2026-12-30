import { afterEach, expect, it, vi } from "vitest";
import { canCompare, drawDifference, highlight, percent } from "./difference";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("counts every pixel once at the strict per-channel threshold, including alpha", () => {
  const base = new Uint8ClampedArray([
    100, 100, 100, 255, 100, 100, 100, 255, 100, 100, 100, 255, 100, 100, 100, 255,
  ]);
  const current = new Uint8ClampedArray([
    100, 100, 100, 255, 92, 108, 92, 255, 91, 90, 130, 255, 100, 100, 100, 240,
  ]);
  expect(highlight(current.slice(), base, 0)).toEqual({ changed: 3, first: 1 });
  expect(highlight(current, base, 8)).toEqual({ changed: 2, first: 2 });
  expect([...current.slice(0, 4)]).toEqual([50, 50, 50, 255]);
  expect([...current.slice(12)]).toEqual([255, 56, 146, 255]);
  expect(highlight(base.slice(), base, 0)).toEqual({ changed: 0, first: -1 });
  expect(() => highlight(current.slice(4), base, 0)).toThrow("Unaligned pixels");
});

it("compares only the requested strip of a larger pixel buffer", () => {
  const current = new Uint8ClampedArray([0, 0, 0, 255, 100, 100, 100, 255, 0, 0, 0, 255]);
  const base = new Uint8ClampedArray([100, 100, 100, 255, 0, 0, 0, 255]);
  expect(highlight(current.subarray(4, 8), base.subarray(0, 4), 0)).toEqual({
    changed: 0,
    first: -1,
  });
  expect([...current]).toEqual([0, 0, 0, 255, 50, 50, 50, 255, 0, 0, 0, 255]);
});

it("doesn't round away rare changes or report a partial difference as complete", () => {
  expect(percent(0, 100)).toBe("0%");
  expect(percent(1, 1_000_000)).toBe("<0.01%");
  expect(percent(1, 3)).toBe("33.33%");
  expect(percent(999999, 1_000_000)).toBe(">99.99%");
  expect(percent(100, 100)).toBe("100%");
  expect(canCompare(4096, 4096)).toBe(true);
  expect(canCompare(4096, 4097)).toBe(false);
  expect(canCompare(18000, 1)).toBe(false);
});

function queueFrames() {
  let id = 0;
  const tasks = new Map<number, FrameRequestCallback>();
  vi.stubGlobal("requestAnimationFrame", (task: FrameRequestCallback) => {
    tasks.set(++id, task);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (key: number) => tasks.delete(key));
  return () => {
    const task = tasks.entries().next().value;
    if (!task) return false;
    tasks.delete(task[0]);
    task[1](10);
    return true;
  };
}

function bitmap(width = 1024) {
  const image = document.createElement("img");
  Object.defineProperties(image, {
    naturalWidth: { value: width },
    naturalHeight: { value: 260 },
  });
  return image;
}

it("reads in bounded strips and returns the first changed coordinate across strips", () => {
  const next = queueFrames();
  const canvas = document.createElement("canvas");
  const finish = vi.fn();
  const selected = bitmap();
  const baseline = bitmap();
  const drawImage = vi.fn();
  const putImageData = vi.fn();
  const context = {
    clearRect: vi.fn(),
    drawImage,
    putImageData,
    getImageData: (_x: number, _y: number, width: number, rows: number) => {
      const data = new Uint8ClampedArray(width * rows * 4);
      if (drawImage.mock.calls.at(-1)?.[0] === selected && rows === 4) {
        data[(width * 2 + 17) * 4 + 2] = 255;
      }
      return { data };
    },
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    context as unknown as CanvasRenderingContext2D,
  );
  const release = drawDifference(canvas, selected, baseline, 0, finish);
  expect(next()).toBe(true);
  expect(finish).not.toHaveBeenCalled();
  expect(next()).toBe(true);
  expect(putImageData).toHaveBeenCalledTimes(2);
  expect(finish).toHaveBeenCalledWith({ changed: 1, first: { x: 17, y: 258 } });
  release();
  expect(canvas.width).toBe(0);
  expect(next()).toBe(false);
});

it("won't scale unequal images, count tainted pixels or finish a cancelled request", () => {
  const next = queueFrames();
  const finish = vi.fn();
  const canvas = document.createElement("canvas");
  const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => {
    throw Error("sensitive browser error");
  });
  drawDifference(canvas, bitmap(), bitmap(800), 0, finish);
  next();
  expect(getContext).not.toHaveBeenCalled();
  expect(finish).toHaveBeenCalledWith();
  drawDifference(canvas, bitmap(), bitmap(), 0, finish);
  next();
  expect(getContext).toHaveBeenCalledTimes(1);
  expect(finish).toHaveBeenCalledTimes(2);
  expect(finish).toHaveBeenLastCalledWith();
  const release = drawDifference(canvas, bitmap(), bitmap(), 0, finish);
  release();
  expect(next()).toBe(false);
  expect(finish).toHaveBeenCalledTimes(2);
});
