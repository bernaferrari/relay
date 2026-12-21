/** @jsxImportSource react */
import { Button } from "@relay/ui-react/components/button";
import { Maximize, Minimize } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type {
  ReportDiagnosticEvent,
  ReportVideoMedia,
  ReportVideoTap,
} from "../data/run-report-model";

import { VideoTapMarker } from "./run-tap-marker";
import { videoTapAt, videoStepAt, type VideoStep } from "../data/run-report-media";

/** Inspect only a server-approved persisted Run video and seek to canonical
 * trace intervals or diagnostic event timestamps. */
export function ReportVideoInspector({
  video,
  seekRequest,
  steps = [],
  onActiveStep,
  diagnostics = [],
}: {
  video: ReportVideoMedia;
  /** A new request seeks even when the same step is selected twice. */
  seekRequest?: { startMs: number };
  steps?: readonly VideoStep[];
  onActiveStep?(id: string | undefined): void;
  diagnostics?: readonly ReportDiagnosticEvent[];
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const [selected, setSelected] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [src, setSrc] = useState<string>();
  const [retry, setRetry] = useState(0);
  const [loading, setLoading] = useState(true);
  const [tap, setTap] = useState<ReportVideoTap>();
  const overlayFullscreen = Boolean(
    video.taps?.length && typeof document !== "undefined" && document.fullscreenEnabled,
  );
  const pendingSeek = useRef<number | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    let localUrl: string | undefined;
    setSelected(undefined);
    setTap(undefined);
    setFailed(false);
    setLoading(true);
    setSrc(undefined);
    async function loadVideo() {
      if (!video.load) {
        if (active) setFailed(true);
        if (active) setLoading(false);
        return;
      }
      try {
        const blob = await video.load(controller.signal);
        if (!active || controller.signal.aborted) return;
        localUrl = URL.createObjectURL(blob);
        setSrc(localUrl);
        setLoading(false);
      } catch {
        if (active && !controller.signal.aborted) {
          setFailed(true);
          setLoading(false);
        }
      }
    }
    void loadVideo();
    return () => {
      active = false;
      controller.abort();
      if (localUrl) URL.revokeObjectURL(localUrl);
    };
  }, [video.load, retry]);
  useEffect(() => {
    pendingSeek.current = seekRequest?.startMs ?? null;
    if (seekRequest && ref.current && ref.current.readyState >= 1) {
      ref.current.currentTime = seekRequest.startMs / 1_000;
      pendingSeek.current = null;
    }
  }, [seekRequest, video.load, retry]);
  function sync(media: HTMLVideoElement) {
    if (media.readyState < 1 || pendingSeek.current !== null) return;
    const ms = media.currentTime * 1_000;
    onActiveStep?.(videoStepAt(steps, ms)?.id);
    // Hold the last confirmed tap briefly so it remains visible during playback.
    const latest = videoTapAt(video.taps, ms);
    const aspect = media.videoWidth / media.videoHeight;
    setTap(
      latest && Math.abs(aspect / (latest.viewport.width / latest.viewport.height) - 1) < 0.02
        ? latest
        : undefined,
    );
  }
  function seek(ms: number, id?: string) {
    if (ref.current && ref.current.readyState >= 1) {
      ref.current.currentTime = Math.max(0, ms / 1_000);
      pendingSeek.current = null;
    } else {
      pendingSeek.current = ms;
    }
    setSelected(id);
  }
  return (
    <section aria-label="Run video inspection" className="grid content-start self-start gap-3">
      {loading ? (
        <p role="status" className="rounded-lg border border-border bg-muted p-4 text-sm">
          Loading recorded video…
        </p>
      ) : failed ? (
        <div className="grid gap-2 rounded-lg border border-border bg-muted p-4 text-sm">
          <p role="alert">
            Recorded video could not be loaded. Saved image evidence remains available below.
          </p>
          <Button size="sm" variant="outline" onClick={() => setRetry((value) => value + 1)}>
            Retry loading video
          </Button>
        </div>
      ) : (
        <div className="group/player relative overflow-hidden rounded-lg bg-black">
          <video
            ref={ref}
            controls
            controlsList={overlayFullscreen ? "nofullscreen" : undefined}
            playsInline
            muted
            aria-label="Recorded test execution"
            preload="metadata"
            src={src}
            onLoadedMetadata={() => {
              if (pendingSeek.current !== null && ref.current) {
                ref.current.currentTime = Math.max(0, pendingSeek.current / 1_000);
                pendingSeek.current = null;
              }
              if (ref.current) sync(ref.current);
            }}
            onTimeUpdate={(event) => sync(event.currentTarget)}
            onSeeking={(event) => sync(event.currentTarget)}
            onSeeked={(event) => sync(event.currentTarget)}
            onError={() => setFailed(true)}
            className="block max-h-128 w-full object-contain group-[:fullscreen]/player:h-full group-[:fullscreen]/player:max-h-none"
          />
          {tap ? <VideoTapMarker tap={tap} /> : null}
          {overlayFullscreen ? (
            <Button
              size="icon-sm"
              variant="secondary"
              className="absolute top-2 right-2"
              onClick={(event) => {
                const player = event.currentTarget.parentElement;
                if (!player) return;
                const change =
                  document.fullscreenElement === player
                    ? document.exitFullscreen()
                    : player.requestFullscreen();
                void change.catch(() => {});
              }}
            >
              <Maximize aria-hidden="true" className="group-[:fullscreen]/player:hidden" />
              <Minimize aria-hidden="true" className="hidden group-[:fullscreen]/player:block" />
              <span className="sr-only group-[:fullscreen]/player:hidden">Full screen</span>
              <span className="sr-only hidden group-[:fullscreen]/player:block">
                Exit full screen
              </span>
            </Button>
          ) : null}
        </div>
      )}
      {diagnostics.length ? (
        <div className="flex flex-wrap gap-2" aria-label="Diagnostic events">
          {diagnostics
            .filter((event) => event.videoTimeMs !== undefined)
            .map((event) => (
              <Button
                key={event.id}
                size="sm"
                variant={selected === event.id ? "secondary" : "outline"}
                onClick={() => seek(event.videoTimeMs!, event.id)}
              >
                {event.title}
              </Button>
            ))}
        </div>
      ) : null}
    </section>
  );
}
