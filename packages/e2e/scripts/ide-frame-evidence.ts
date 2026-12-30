import { crc32, inflateSync } from "node:zlib";
import { dirname, isAbsolute, join } from "node:path";
import type { Report } from "e2e";
import { PNG } from "pngjs";
import { journeys, type Route } from "../examples/cursor-ide/navigation.js";
import { sha } from "../src/fleet-plan.js";
import { readEvidence } from "../src/fleet-report.js";

type Approval = {
  reportSha256: string;
  caseId: string;
  stepIndex: number;
  route: Route;
  file: string;
  sha256: string;
};
export type FrameSource = Approval & { title: string; source: string; size: number };
const maxFrame = 8 * 1024 * 1024;
const maxFrames = 128;
const totalBytes = 64 * 1024 * 1024;
const safeKey = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,95}$/;

function check(value: unknown): asserts value {
  if (!value) throw Error("Invalid, unavailable or changed IDE frame evidence.");
}

// Titles and routes have already been validated against the local navigation
// catalog. Only a named step's own explicit screenshot can fill that step.
export function collectFrames(report: Report, reportSha256: string) {
  const frames: FrameSource[] = [];
  for (const result of report.run.results) {
    if (!result.selected || !result.attempts.length) continue;
    const [caseId, journey] = Object.entries(journeys).find(
      ([, j]) => j.title === result.titlePath.at(-1),
    )!;
    const attempt = result.attempts[0];
    if (!Array.isArray(attempt.artifacts)) continue;
    const groups = attempt.steps.filter((step) => step.api === "test.step");
    for (const [stepIndex, group] of groups.entries()) {
      const route = journey.steps[stepIndex];
      check(safeKey.test(caseId) && safeKey.test(route));
      const captures = attempt.steps.filter(
        (s) => s.parent === group.index && s.api === "app.screenshot",
      );
      if (captures.length !== 1) continue;
      const shot = captures[0];
      if (
        shot.status !== "passed" ||
        shot.label !== route ||
        shot.actor !== undefined ||
        !shot.id ||
        attempt.steps.filter((s) => s.id === shot.id).length !== 1
      )
        continue;
      const matches = attempt.artifacts.filter(
        (a) =>
          a.kind === "screenshot" && a.producer?.kind === "step" && a.producer.stepId === shot.id,
      );
      if (matches.length !== 1) continue;
      const image = matches[0];
      if (
        !image.id ||
        image.actor !== undefined ||
        image.url !== undefined ||
        !Array.isArray(shot.artifacts) ||
        !shot.artifacts.includes(image.id) ||
        attempt.artifacts.filter((a) => a.id === image.id).length !== 1 ||
        image.mediaType !== "image/png" ||
        image.redaction !== "complete" ||
        !image.path ||
        !image.sha256 ||
        !/^[a-f0-9]{64}$/.test(image.sha256) ||
        !image.size ||
        !Number.isSafeInteger(image.size) ||
        image.size > maxFrame ||
        image.size < 1
      )
        continue;
      frames.push({
        reportSha256,
        caseId,
        stepIndex,
        route,
        title: journey.title,
        source: image.path,
        size: image.size,
        sha256: image.sha256,
        file:
          reportSha256.slice(0, 12) +
          "-" +
          caseId +
          "-" +
          String(stepIndex + 1).padStart(2, "0") +
          "-" +
          route +
          ".png",
      });
    }
  }
  return frames;
}

// Accept bounded, non-interlaced grayscale or RGB PNGs with optional alpha. Keep
// the original pixel stream, dropping ancillary metadata such as EXIF and text.
function pixelPNG(bytes: Buffer) {
  check(bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")));
  const parts = [bytes.subarray(0, 8)];
  const compressed: Buffer[] = [];
  let row = 0,
    height = 0,
    chunks = 0;
  for (let i = 8; i + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(i);
    const end = i + 12 + length;
    check(
      ++chunks <= 16384 &&
        end <= bytes.length &&
        crc32(bytes.subarray(i + 4, end - 4)) === bytes.readUInt32BE(end - 4),
    );
    const type = bytes.toString("latin1", i + 4, i + 8);
    const data = bytes.subarray(i + 8, end - 4);
    if (i === 8) {
      check(type === "IHDR" && length === 13);
      const width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      check(
        width > 0 && height > 0 && width <= 8192 && height <= 8192 && width * height <= 16_777_216,
      );
      const channels = [1, 0, 3, 0, 2, 0, 4][data[9]];
      check(data[8] === 8 && channels && data[10] === 0 && data[11] === 0 && data[12] === 0);
      row = 1 + width * channels;
    } else if (type === "IDAT") {
      compressed.push(data);
    } else if (type === "IEND") {
      check(!length && end === bytes.length && compressed.length);
      const input = Buffer.concat(compressed);
      const pixels = inflateSync(input, { maxOutputLength: row * height });
      check(pixels.length === row * height);
      for (let y = 0; y < height; y++) check(pixels[y * row] <= 4);
      return Buffer.concat([...parts, bytes.subarray(i, end)]);
    } else {
      check(/^[a-z][A-Za-z]{3}$/.test(type) && type !== "acTL" && type !== "tRNS");
      i = end;
      continue;
    }
    parts.push(bytes.subarray(i, end));
    i = end;
  }
  throw Error("Incomplete PNG.");
}

export function frameBudget() {
  let count = 0,
    total = 0;
  return async (path: string, frame: FrameSource) => {
    check(++count <= maxFrames && (total += frame.size) <= totalBytes);
    const bytes = await readEvidence(path, frame.size);
    check(bytes.length === frame.size && sha(bytes) === frame.sha256);
    return { original: bytes, pixels: pixelPNG(bytes) };
  };
}

export function approval(frame: FrameSource): Approval {
  const { reportSha256, caseId, stepIndex, route, file, sha256 } = frame;
  return { reportSha256, caseId, stepIndex, route, file, sha256 };
}

// Coordinates are in the reviewed PNG's pixel grid, with the origin at top left.
// Erase pixels before serializing. Neither CSS overlays nor canvas clipping
// would keep the original image out of a downloaded, inspectable document.
function maskPixels(pixels: Buffer, masks: unknown) {
  check(Array.isArray(masks) && masks.length > 0 && masks.length <= 24);
  const bitmap = PNG.sync.read(pixels);
  const { width, height, data } = bitmap;
  for (const area of masks) {
    check(Array.isArray(area) && area.length === 4 && area.every(Number.isSafeInteger));
    const [x, y, w, h] = area;
    check(x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= width && y + h <= height);
    for (let row = y; row < y + h; row++) {
      const start = 4 * (width * row + x);
      data.fill(Buffer.from([45, 50, 59, 255]), start, start + w * 4);
    }
  }
  const output = PNG.sync.write(bitmap, { deflateLevel: 6, filterType: 1 });
  check(output.length <= maxFrame);
  return output;
}

export async function approveFrames(path: string, frames: FrameSource[]) {
  check(isAbsolute(path));
  const list: unknown = JSON.parse((await readEvidence(path, 128 * 1024)).toString("utf8"));
  check(Array.isArray(list) && list.length > 0 && list.length <= maxFrames);
  const verified = new Map<FrameSource, string>();
  const read = frameBudget();
  let outputBytes = 0;
  for (const item of list) {
    check(item && typeof item === "object");
    const frame = frames.find(
      (f) =>
        f.reportSha256 === item.reportSha256 &&
        f.caseId === item.caseId &&
        f.stepIndex === item.stepIndex,
    );
    check(
      frame &&
        !verified.has(frame) &&
        Object.keys(item).length === (Object.hasOwn(item, "masks") ? 7 : 6) &&
        Object.entries(approval(frame)).every(([k, v]) => item[k] === v),
    );
    // Never resolve a path from the manifest. It can only select vetted,
    // locally generated basenames, pinned by the upstream image digest.
    const { pixels } = await read(join(dirname(path), frame.file), frame);
    const visible = Object.hasOwn(item, "masks") ? maskPixels(pixels, item.masks) : pixels;
    check((outputBytes += visible.length) <= totalBytes);
    verified.set(frame, "data:image/png;base64," + visible.toString("base64"));
  }
  return verified;
}
