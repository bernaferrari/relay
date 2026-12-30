export type Point = { x: number; y: number };
export type Difference = { changed: number; first?: Point };

// Work on the browser's decoded RGBA pixels at their original coordinates.
// The tolerance is the largest allowed absolute change in *each* channel.
export function highlight(
  selected: Uint8ClampedArray,
  baseline: Uint8ClampedArray,
  tolerance: number,
) {
  if (selected.length !== baseline.length || selected.length % 4) throw Error("Unaligned pixels");
  // Each channel read stays within the verified, equally sized RGBA views.
  const pixels = new DataView(selected.buffer, selected.byteOffset, selected.byteLength);
  const reference = new DataView(baseline.buffer, baseline.byteOffset, baseline.byteLength);
  let changed = 0;
  let first = -1;
  for (let i = 0; i < selected.length; i += 4) {
    if (
      Math.abs(pixels.getUint8(i) - reference.getUint8(i)) > tolerance ||
      Math.abs(pixels.getUint8(i + 1) - reference.getUint8(i + 1)) > tolerance ||
      Math.abs(pixels.getUint8(i + 2) - reference.getUint8(i + 2)) > tolerance ||
      Math.abs(pixels.getUint8(i + 3) - reference.getUint8(i + 3)) > tolerance
    ) {
      changed++;
      if (first === -1) first = i / 4;
      selected[i] = 255;
      selected[i + 1] = 56;
      selected[i + 2] = 146;
    } else {
      const luma =
        (pixels.getUint8(i) * 0.21 +
          pixels.getUint8(i + 1) * 0.72 +
          pixels.getUint8(i + 2) * 0.07) /
        2;
      selected[i] = luma;
      selected[i + 1] = luma;
      selected[i + 2] = luma;
    }
    selected[i + 3] = 255;
  }
  return { changed, first };
}

export function percent(changed: number, total: number) {
  if (!changed) return "0%";
  const value = (changed / total) * 100;
  if (value < 0.01) return "<0.01%";
  if (value > 99.99 && changed < total) return ">99.99%";
  return Number(value.toFixed(2)) + "%";
}

export function canCompare(width: number, height: number) {
  return (
    width > 0 && height > 0 && width <= 16384 && height <= 16384 && width * height <= 16_777_216
  );
}

// Read back bounded strips so even a large Retina window doesn't require
// full-frame input buffers. Yield between strips for input and cancellation.
export function drawDifference(
  canvas: HTMLCanvasElement,
  selected: HTMLImageElement,
  baseline: HTMLImageElement,
  tolerance: number,
  finish: (result?: Difference) => void,
) {
  const { naturalWidth: width, naturalHeight: height } = selected;
  const rows = Math.max(1, Math.floor(262144 / width));
  const scratch = document.createElement("canvas");
  const result: Difference = { changed: 0 };
  let y = 0;
  function paint() {
    try {
      if (y === 0) {
        if (
          !canCompare(width, height) ||
          width !== baseline.naturalWidth ||
          height !== baseline.naturalHeight
        ) {
          finish();
          return;
        }
        canvas.width = width;
        canvas.height = height;
        scratch.width = width;
        scratch.height = Math.min(rows, height);
      }
      const output = canvas.getContext("2d");
      const context = scratch.getContext("2d", { willReadFrequently: true });
      if (!output || !context) {
        finish();
        return;
      }
      const count = Math.min(rows, height - y);
      const read = (image: HTMLImageElement) => {
        context.clearRect(0, 0, width, count);
        context.drawImage(image, 0, y, width, count, 0, 0, width, count);
        return context.getImageData(0, 0, width, count);
      };
      const pixels = read(selected);
      const { changed, first } = highlight(pixels.data, read(baseline).data, tolerance);
      result.changed += changed;
      if (first >= 0 && !result.first) {
        result.first = { x: first % width, y: y + Math.floor(first / width) };
      }
      output.putImageData(pixels, 0, y);
      y += count;
      if (y < height) frame = requestAnimationFrame(paint);
      else finish(result);
    } catch {
      finish();
    }
  }
  let frame = requestAnimationFrame(paint);
  return () => {
    cancelAnimationFrame(frame);
    canvas.width = 0;
    scratch.width = 0;
  };
}
