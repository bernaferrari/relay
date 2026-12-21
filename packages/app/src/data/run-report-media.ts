import type {
  ReportDiagnosticEvent,
  ReportEvidenceItem,
  ReportVideoMedia,
  ReportVideoTap,
  ReportTimelineItem,
} from "./run-report-model";

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
function text(value: unknown): string | undefined {
  const result = typeof value === "string" ? value.trim().slice(0, 8_192) : "";
  return result || undefined;
}
function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}
function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
function publicText(value: unknown): string | undefined {
  const result = text(value);
  return result && result.length <= 8_192 ? result : undefined;
}

const MAX_INLINE_EVIDENCE_BASE64_CHARS = 24 * 1_024 * 1_024;

export function frameImageMedia(frame: Record<string, unknown>): ReportEvidenceItem["media"] {
  const mime = text(frame.mime)?.toLocaleLowerCase();
  const base64 =
    typeof frame.base64 === "string" && frame.base64.length <= MAX_INLINE_EVIDENCE_BASE64_CHARS
      ? frame.base64.replace(/\s+/gu, "")
      : undefined;
  if (!mime || !["image/jpeg", "image/png", "image/webp"].includes(mime) || !base64)
    return undefined;
  if (!/^[a-zA-Z0-9+/]+={0,2}$/u.test(base64)) return undefined;
  const width = finite(frame.width);
  const height = finite(frame.height);
  return {
    kind: "image",
    src: `data:${mime};base64,${base64}`,
    ...(width && width > 0 ? { width } : {}),
    ...(height && height > 0 ? { height } : {}),
  };
}

export function reportVideoMedia(runId: string, rawRun: unknown): ReportVideoMedia | undefined {
  const artifacts = array(record(rawRun)?.artifacts);
  const file = artifacts.flatMap((value) => {
    const artifact = record(value);
    if (text(artifact?.kind) !== "video") return [];
    return array(record(artifact?.data)?.files).flatMap((item) => {
      const path = text(record(item)?.path);
      const bytes = finite(record(item)?.bytes);
      const match = /^video\/([^/]+)\.(mp4|webm)$/iu.exec(path ?? "");
      return match && bytes !== undefined && bytes > 0
        ? [
            {
              path,
              file: match[1]!,
              ext: match[2]!.toLowerCase() as "mp4" | "webm",
              finishedAt: finite(record(artifact?.data)?.stoppedAt) ?? finite(artifact?.capturedAt),
            },
          ]
        : [];
    });
  })[0];
  if (!file) return undefined;
  const starts = artifacts.map(record).filter((item) => item?.kind === "video-start");
  // The browser recorder writes WebM for the requested MP4 basename.
  const matches = starts.filter((item) => {
    const path = text(record(item?.data)?.path);
    return path === file.path || (file.ext === "webm" && path === `video/${file.file}.mp4`);
  });
  const start =
    matches.length === 1
      ? matches[0]
      : starts.length === 1 && !text(record(starts[0]?.data)?.path)
        ? starts[0]
        : undefined;
  const startedAt = finite(start?.capturedAt);
  const finishedAt = file.finishedAt;
  const run = record(rawRun);
  const profile = record(run?.targetProfile);
  const fallbackViewport =
    record(record(run?.browserCaseProfile)?.viewport) ?? record(profile?.viewport);
  // Android input and full-resolution screenshots share pixels. A Retina
  // raster alone cannot tell us the logical iOS input viewport.
  const androidFrames = new Map(
    (run?.platform === "android" ? array(run.frames) : [])
      .map(record)
      .filter((frame) => finite(frame?.width) && finite(frame?.height))
      .map((frame) => [text(frame?.path), frame]),
  );
  const taps: ReportVideoTap[] = [];
  for (const artifact of artifacts.map(record)) {
    if (artifact?.kind !== "target-resolution" || startedAt === undefined) continue;
    const data = record(artifact.data);
    const at = finite(data?.tapAt) ?? finite(artifact.capturedAt);
    const framePath = text(data?.beforeFramePath);
    const viewport =
      record(data?.viewport) ??
      (framePath ? androidFrames.get(framePath) : undefined) ??
      fallbackViewport;
    const width = finite(viewport?.width);
    const height = finite(viewport?.height);
    const point = record(data?.point);
    const x = finite(point?.x);
    const y = finite(point?.y);
    if (
      at === undefined ||
      at < startedAt ||
      (finishedAt !== undefined && at > finishedAt) ||
      !width ||
      !height ||
      x === undefined ||
      y === undefined ||
      x >= width ||
      y >= height
    )
      continue;
    taps.push({ atMs: at - startedAt, x, y, viewport: { width, height } });
  }
  return {
    ...(taps.length ? { taps: taps.sort((a, b) => a.atMs - b.atMs) } : {}),
    kind: "video",
    src: `/runs/${encodeURIComponent(runId)}/video/${encodeURIComponent(`${file.file}.${file.ext}`)}`,
    mime: file.ext === "webm" ? "video/webm" : "video/mp4",
    clock: {
      ...(startedAt === undefined ? {} : { startedAt }),
      ...(finishedAt === undefined ? {} : { finishedAt }),
    },
  };
}

export function mapDiagnosticEventsToVideo(
  events: readonly ReportDiagnosticEvent[],
  clock: ReportVideoMedia["clock"],
): readonly ReportDiagnosticEvent[] {
  const startedAt = clock.startedAt;
  if (startedAt === undefined) return events;
  return events.map((event) => ({
    ...event,
    ...(event.at === undefined ||
    event.at < startedAt ||
    (clock.finishedAt !== undefined && event.at > clock.finishedAt)
      ? {}
      : { videoTimeMs: event.at - startedAt }),
  }));
}

export function reportDiagnosticEvents(rawEvidence: unknown): ReportDiagnosticEvent[] {
  const evidence = record(rawEvidence);
  const sources = [
    ...array(evidence?.logs).map((value) => ({ value, prefix: "log" })),
    ...array(evidence?.network).map((value) => ({ value, prefix: "network" })),
    ...array(evidence?.crash).map((value) => ({ value, prefix: "crash" })),
  ];
  return sources
    .flatMap(({ value, prefix }, index) => {
      const item = record(value);
      const title = publicText(item?.message ?? item?.title ?? item?.detail);
      if (!title) return [];
      const at = finite(item?.at ?? item?.capturedAt ?? item?.timestamp);
      return [
        {
          id: `${prefix}-${text(item?.id) ?? index + 1}`,
          title,
          ...(at === undefined ? {} : { at }),
        },
      ];
    })
    .slice(0, 200);
}

/** Trace times are wall-clock timestamps; media seeks are offsets from capture start. */
export function traceVideoInterval(
  step: { startedAt?: number; finishedAt?: number },
  clock: ReportVideoMedia["clock"],
): { startMs: number; endMs?: number } | undefined {
  if (
    step.startedAt === undefined ||
    clock.startedAt === undefined ||
    step.startedAt < clock.startedAt ||
    (clock.finishedAt !== undefined && step.startedAt > clock.finishedAt)
  )
    return undefined;
  const end = step.finishedAt;
  return {
    startMs: step.startedAt - clock.startedAt,
    ...(end !== undefined &&
    end >= step.startedAt &&
    (clock.finishedAt === undefined || end <= clock.finishedAt)
      ? { endMs: end - clock.startedAt }
      : {}),
  };
}

export type VideoStep = { id: string; title: string; startMs: number; endMs?: number };

export function videoSteps(
  items: readonly ReportTimelineItem[],
  clock: ReportVideoMedia["clock"],
): VideoStep[] {
  return items
    .flatMap((item) => {
      const interval = traceVideoInterval(item, clock);
      return interval ? [{ id: item.id, title: item.title, ...interval }] : [];
    })
    .sort((a, b) => a.startMs - b.startMs);
}

/** Nested traces take precedence while active. An open interval ends at the next start. */
export function videoStepAt(steps: readonly VideoStep[], ms: number) {
  for (let index = steps.length - 1; index >= 0; index--) {
    const step = steps[index]!;
    if (
      step.startMs <= ms &&
      (ms === step.startMs || ms < (step.endMs ?? steps[index + 1]?.startMs ?? Infinity))
    )
      return step;
  }
  return undefined;
}

export function videoTapAt(taps: readonly ReportVideoTap[] | undefined, ms: number) {
  if (!taps) return undefined;
  for (let index = taps.length - 1; index >= 0; index--) {
    const tap = taps[index]!;
    if (tap.atMs <= ms) return ms - tap.atMs < 650 ? tap : undefined;
  }
  return undefined;
}
