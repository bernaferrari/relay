import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, CheckCircle2, Clock3, FileSearch, TriangleAlert } from "lucide-react";
import { Button } from "@relay/ui-react/components/button";
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogDescription,
} from "@relay/ui-react/components/dialog";
import { fleetMediaUrl } from "@relay/client/fleet-web";
import type { FleetFocus, FleetInspection } from "@relay/protocol/fleet";
import type { FleetService } from "../data/fleet-service";
import { stamp } from "./fleet-summary";

type Read = NonNullable<FleetService["inspect"]>;
const ms = (value: number) => (value < 1000 ? value + " ms" : (value / 1000).toFixed(1) + " s");
type Step = FleetInspection["attempts"][number]["steps"][number];
const advice = {
  passed: "The worker reported a clean pass. Compare timing and steps with earlier runs.",
  cleanup: "Check teardown and remaining app processes before the next test.",
  selector:
    "The target was missing. Compare the last passing control with the current accessible role and name.",
  ambiguous:
    "Multiple controls matched. Narrow the locator to the intended container or stable test ID.",
  setup: "Check setup, account state and the target build before rerunning.",
  assertion:
    "Check the first failing assertion against the earlier run. Preserve the expected behavior.",
  infrastructure:
    "Check worker health, setup and deadline. This result cannot establish a product failure.",
  retry: "Inspect each attempt for shared state, missing readiness checks or timing differences.",
  review: "Start with the first unsuccessful step and compare the runner and app state.",
};
export function maintenanceSignal(info: FleetInspection) {
  if (info.result === "blocked")
    return { title: "Inconclusive result", detail: advice.infrastructure };
  const peers = info.history.filter((h) => h.sameBuild && h.sameProject);
  const currentPass = info.result === "passed";
  const alternating = peers.some((h) => h.passed !== currentPass);
  const prior = info.history
    .filter((h) => h.sameProject && h.passed)
    .map((h) => h.durationMs)
    .sort((a, b) => a - b);
  const median = prior.length >= 3 ? prior[Math.floor(prior.length / 2)] : undefined;
  if (info.mixed || alternating)
    return {
      title: "Possible flake",
      detail:
        (info.mixed
          ? "Attempts disagreed. "
          : "The same build and project had both passes and failures. ") +
        "Check timing, shared accounts and cleanup before changing the test.",
    };
  if (!currentPass && peers.some((h) => !h.passed))
    return { title: "Recurring failure", detail: advice[info.category] };
  if (!currentPass && info.history.find((h) => h.sameProject)?.passed)
    return { title: "Previously passing", detail: advice[info.category] };
  if (
    currentPass &&
    median !== undefined &&
    info.durationMs >= median + 1000 &&
    info.durationMs >= 1.5 * median
  )
    return {
      title: "Slower than usual",
      detail:
        "Earlier clean runs had a median duration of " +
        ms(median) +
        ". Compare the longest steps.",
    };
  return { title: currentPass ? "Passed" : "Needs review", detail: advice[info.category] };
}
function Timeline({ info, baseline }: { info: FleetInspection; baseline?: FleetInspection }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState(false);
  const [position, setPosition] = useState<number>();
  const start = info.attempts.find((a) => a.status === "failed") ?? info.attempts[0];
  const [attemptIndex, setAttempt] = useState(start?.index ?? 1);
  const attempt = info.attempts.find((a) => a.index === attemptIndex);
  const steps = attempt?.steps ?? [];
  const media = info.media.filter((m) => m.attempt === attemptIndex);
  const clips = media.filter((m) => m.type.startsWith("video/"));
  const images = media.filter((m) => m.type.startsWith("image/"));
  const logs = media.filter((m) => m.type === "text/plain");
  const [pick, setPick] = useState<string>();
  const clip = clips.find((m) => m.hash === pick) ?? clips[0];
  const [selected, setSelected] = useState<number>();
  const step =
    position === undefined
      ? (steps.find((s) => s.index === selected) ??
        steps.find((s) => s.status === "failed") ??
        steps[0])
      : steps.filter((s) => s.atMs !== undefined && s.atMs <= position).at(-1);
  const [frame, setFrame] = useState<string>();
  const image =
    images.find((m) => m.hash === frame) ??
    images.find((m) => m.step === step?.index) ??
    images
      .filter((m) => m.atMs !== undefined && m.atMs <= (position ?? step?.atMs ?? 0))
      .sort((a, b) => b.atMs! - a.atMs!)[0] ??
    images[0];
  function select(s: Step) {
    setFrame(undefined);
    setSelected(s.index);
    setPosition(undefined);
    if (video.current && s.atMs !== undefined && clip?.atMs !== undefined) {
      video.current.pause();
      video.current.currentTime = Math.max(0, s.atMs - clip.atMs) / 1000;
    }
  }
  const earlier = baseline?.attempts[0]?.steps ?? [];
  return (
    <section className="grid min-w-0 gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="mr-auto text-sm font-semibold">Execution timeline</h3>
        {info.attempts.length > 1 &&
          info.attempts.map((a) => (
            <Button
              key={a.index}
              className="min-h-11"
              variant={a.index === attemptIndex ? "secondary" : "ghost"}
              aria-pressed={a.index === attemptIndex}
              onClick={() => {
                setFrame(undefined);
                setAttempt(a.index);
                setSelected(undefined);
                setPosition(undefined);
                setError(false);
              }}
            >
              Attempt {a.index}
            </Button>
          ))}
      </div>
      {attempt && !attempt.cleaned && (
        <p role="alert" className="text-sm">
          Cleanup did not finish cleanly.
        </p>
      )}
      {!!media.length && (
        <div className="grid min-w-0 gap-3 rounded-xl border bg-muted/40 p-3">
          {clips.length > 1 && (
            <div className="flex flex-wrap gap-2">
              {clips.map((m, i) => (
                <Button
                  variant="outline"
                  className="min-h-11"
                  key={m.hash}
                  aria-pressed={clip === m}
                  onClick={() => {
                    setPick(m.hash);
                    setPosition(undefined);
                    setError(false);
                  }}
                >
                  Recording {i + 1}
                </Button>
              ))}
            </div>
          )}
          {clip && (
            <video
              key={clip.hash}
              aria-label="Test recording"
              className="max-h-80 w-full rounded-lg bg-black"
              controls
              muted
              playsInline
              preload="metadata"
              src={fleetMediaUrl(info.focus, clip.hash)}
              onError={() => setError(true)}
              onPlay={() => setFrame(undefined)}
              onTimeUpdate={(e) => {
                if (clip.atMs !== undefined && !e.currentTarget.paused)
                  setPosition(clip.atMs + e.currentTarget.currentTime * 1000);
              }}
              onSeeked={(e) => {
                if (clip.atMs !== undefined)
                  setPosition(clip.atMs + e.currentTarget.currentTime * 1000);
              }}
              ref={video}
            />
          )}
          {images.length > 1 && (
            <div className="flex flex-wrap gap-2">
              {images.map((m, i) => (
                <Button
                  variant="outline"
                  className="min-h-11"
                  key={m.hash}
                  aria-pressed={image === m}
                  onClick={() => {
                    video.current?.pause();
                    setFrame(m.hash);
                    setError(false);
                    setSelected(m.step);
                    setPosition(m.atMs);
                  }}
                >
                  Screenshot {i + 1}
                </Button>
              ))}
            </div>
          )}
          {image && (
            <figure className="grid gap-2">
              <img
                src={fleetMediaUrl(info.focus, image.hash)}
                alt={image.step ? "Captured at step " + image.step : "Test screenshot"}
                className="max-h-72 w-full rounded-lg object-contain"
                onError={() => setError(true)}
              />
              <figcaption className="text-xs text-muted-foreground">
                {image.step ? "Screenshot · Step " + image.step : "Screenshot"}
                {image.atMs !== undefined ? " · " + ms(image.atMs) : ""}
              </figcaption>
            </figure>
          )}
          {logs.map((m, i) => (
            <a
              key={m.hash}
              className="inline-flex min-h-11 flex-wrap items-center gap-1 rounded-md px-2 text-sm text-primary hover:underline aria-[current=step]:bg-primary/10"
              aria-current={m.step !== undefined && m.step === step?.index ? "step" : undefined}
              target="_blank"
              rel="noopener noreferrer"
              href={fleetMediaUrl(info.focus, m.hash)}
            >
              {[
                "Open log " + (i + 1),
                m.step ? "Step " + m.step : null,
                m.atMs !== undefined ? "+" + ms(m.atMs) : null,
              ]
                .filter(Boolean)
                .join(" · ")}
              <ArrowUpRight className="size-4" aria-hidden="true" />
            </a>
          ))}
          {error && (
            <p role="alert">A capture is unavailable. Check its integrity or retention settings.</p>
          )}
        </div>
      )}
      {!steps.length && (
        <p className="text-sm text-muted-foreground">No steps were recorded for this attempt.</p>
      )}
      {!!steps.length && (
        <ol className="max-h-80 min-w-0 divide-y overflow-y-auto rounded-xl border">
          {steps.map((s) => {
            const old = earlier[s.index - 1];
            const change =
              old && old.operation === s.operation ? s.durationMs - old.durationMs : undefined;
            return (
              <li key={s.index}>
                <button
                  type="button"
                  onClick={() => select(s)}
                  aria-current={s === step ? "step" : undefined}
                  className="flex min-h-12 w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-[current=step]:bg-primary/5"
                >
                  <span className="w-5 shrink-0 text-xs text-muted-foreground tabular-nums">
                    {s.index}
                  </span>
                  <span className="grid flex-1 gap-0.5">
                    <span className="font-medium capitalize">{s.operation}</span>
                    <span className="text-xs text-muted-foreground">
                      {[
                        s.atMs !== undefined ? "+" + ms(s.atMs) : null,
                        s.line ? "Line " + s.line : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </span>
                  <span
                    className={
                      s.status === "failed"
                        ? "font-medium text-destructive"
                        : "text-xs text-muted-foreground"
                    }
                  >
                    {s.status}
                  </span>
                  <span className="grid shrink-0 gap-0.5 text-right text-xs tabular-nums">
                    {ms(s.durationMs)}
                    {change !== undefined && change !== 0 && (
                      <span className="text-muted-foreground">
                        {change > 0 ? "+" : "−"}
                        {ms(Math.abs(change))}
                      </span>
                    )}
                    {old && change === undefined && <span>Changed</span>}
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      )}
      {info.truncated && (
        <p className="text-xs text-muted-foreground">
          Only the first 20 attempts and 2,000 steps are shown. The full timeline is in the private
          report.
        </p>
      )}
    </section>
  );
}
function Inspection({ info, read }: { info: FleetInspection; read: Read }) {
  const [selection, setSelection] = useState<string>();
  const reference = info.history.find((row) => row.jobId === selection && row.available);
  const baseline = useQuery({
    queryKey: ["fleet", "compare", info.focus.caseHash, reference?.jobId, reference?.digest],
    enabled: !!reference,
    retry: false,
    gcTime: 0,
    queryFn: () =>
      read({
        caseHash: info.focus.caseHash,
        jobId: reference!.jobId,
        digest: reference!.digest,
        index: reference!.index,
      }),
  });
  const finding = maintenanceSignal(info);
  const Icon = info.result === "passed" ? CheckCircle2 : TriangleAlert;
  const earlier = baseline.data;
  return (
    <>
      <div className="flex gap-3 rounded-xl border bg-muted/40 p-4">
        <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        <div className="grid min-w-0 gap-1 text-sm">
          <strong className="font-semibold">
            {finding.title} · {ms(info.durationMs)}
          </strong>
          <p className="leading-5 text-muted-foreground">{finding.detail}</p>
        </div>
      </div>
      <div className={"grid min-w-0 gap-5 " + (earlier ? "md:grid-cols-2" : "")}>
        <div className="grid min-w-0 content-start gap-2">
          {earlier && <p className="text-sm font-medium">Current run · {ms(info.durationMs)}</p>}
          <Timeline info={info} baseline={earlier} />
        </div>
        {earlier && (
          <div className="grid min-w-0 content-start gap-2">
            <p className="text-sm font-medium wrap-anywhere">
              {reference?.jobId} · {ms(earlier.durationMs)}
            </p>
            <Timeline key={earlier.reportHash} info={earlier} />
          </div>
        )}
      </div>
      {earlier &&
        earlier.attempts.some((a) => a.steps.length > 0) &&
        info.attempts.some((a) => a.steps.length > 0) && (
          <p className="text-xs text-muted-foreground">
            Time differences compare matching operations at the same step number with the first
            earlier attempt.
          </p>
        )}
      {baseline.isError && (
        <p role="alert">
          The comparison is unavailable. Check whether the report is still retained.
        </p>
      )}
      {!!info.history.length && (
        <section className="grid min-w-0 gap-2">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <Clock3 className="size-4" aria-hidden="true" />
            Recent history
          </h3>
          {info.history.map((row) => (
            <div
              key={row.jobId}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t py-2 text-sm"
            >
              <div className="grid min-w-32 flex-1 gap-1">
                <strong className="font-medium wrap-anywhere">{row.jobId}</strong>
                <span className="text-xs text-muted-foreground">
                  {stamp(row.createdAt)} ·{" "}
                  {row.sameProject
                    ? row.sameBuild
                      ? "Same build"
                      : "Different build"
                    : "Different project revision"}
                </span>
              </div>
              <span>
                {row.passed ? "Passed" : "Review"} · {ms(row.durationMs)}
              </span>
              {row.available ? (
                <Button
                  className="min-h-11"
                  variant="outline"
                  aria-pressed={reference === row}
                  onClick={() => setSelection(reference === row ? undefined : row.jobId)}
                >
                  {reference === row ? "Close comparison" : "Compare"}
                </Button>
              ) : (
                <span className="text-xs">Archived</span>
              )}
            </div>
          ))}
        </section>
      )}
      {info.category === "selector" && (
        <details className="grid min-w-0 gap-2 rounded-lg border p-3 text-sm">
          <summary className="min-h-8 cursor-pointer font-medium">Review a locator repair</summary>
          <p className="mb-2 leading-5">
            On a trusted Mac, use the failed export, the original checkout and a reviewed list of
            current controls. Stage the proposal separately and verify it with a fresh run before
            accepting it.
          </p>
          <code className="block rounded-lg bg-muted p-3 text-xs wrap-anywhere select-all">
            {'pnpm e2e:repair suggest --run "$RUN" --project "$PROJECT" --case-hash ' +
              info.focus.caseHash +
              " --plan-digest " +
              info.focus.digest +
              ' --candidates "$CONTROLS" --out "$PROPOSAL"'}
          </code>
        </details>
      )}
    </>
  );
}
export function InspectTest({ focus, read }: { focus: FleetFocus; read: Read }) {
  const [open, setOpen] = useState(false);
  const result = useQuery({
    queryKey: ["fleet", "inspect", focus],
    queryFn: () => read(focus),
    enabled: open,
    retry: false,
    gcTime: 0,
    staleTime: 0,
  });
  return (
    <>
      <Button
        className="min-h-11 justify-self-start"
        variant="outline"
        onClick={() => setOpen(true)}
      >
        <FileSearch aria-hidden="true" />
        Inspect test
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90dvh] min-w-0 gap-5 overflow-y-auto p-5 sm:max-w-3xl">
          <div className="grid min-w-0 gap-1 pr-6">
            <DialogTitle>Test evidence</DialogTitle>
            <DialogDescription className="wrap-anywhere">
              {focus.jobId} · Batch {focus.index} · {focus.caseHash.slice(0, 12)}
            </DialogDescription>
          </div>
          {open &&
            (result.isError ? (
              <div role="alert" className="grid gap-2 text-sm">
                Evidence is unavailable. Check your access and the retained report.
                <Button variant="outline" onClick={() => void result.refetch()}>
                  Try again
                </Button>
              </div>
            ) : result.isPending ? (
              <p role="status">Checking the report…</p>
            ) : (
              <Inspection info={result.data} read={read} />
            ))}
        </DialogContent>
      </Dialog>
    </>
  );
}
