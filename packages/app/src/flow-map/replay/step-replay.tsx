import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Film,
  ImageOff,
  Pause,
  Play,
  RotateCcw,
  X,
} from "lucide-react";
import { Frame } from "../frames";
import { Mark } from "../cards";
import { duration, statusNames, type FlowCase } from "../model";
import { makeTrack, position, timestamp, type Pace } from "./track";
import "./globals.css";

export function StepReplay({
  item,
  date,
  index,
  onInspect,
}: {
  item: FlowCase;
  date: string;
  index: number;
  onInspect: (step: number) => void;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [time, seek] = useState(0);
  const [pace, setPace] = useState<Pace>("steps");
  const track = useMemo(() => makeTrack(item.steps, pace), [item, pace]);
  const { clips, total } = track;
  const current = position(track, time);
  const at = current?.at ?? 0;
  const ended = time >= total;
  const toggle = () => {
    if (ended) seek(0);
    setPlaying(!playing);
  };
  function go(to: number) {
    if (!clips[to]) return;
    setPlaying(false);
    seek(clips[to].start);
  }
  useEffect(() => {
    if (!playing || !open) return;
    let last = performance.now();
    const tick = window.setInterval(() => {
      const now = performance.now();
      const elapsed = now - last;
      last = now;
      seek((ms) => Math.min(total, ms + elapsed));
    }, 50);
    const pause = () => {
      if (document.hidden) setPlaying(false);
    };
    document.addEventListener("visibilitychange", pause);
    return () => {
      clearInterval(tick);
      document.removeEventListener("visibilitychange", pause);
    };
  }, [playing, open, total]);
  useEffect(() => {
    if (ended) setPlaying(false);
  }, [ended]);
  useEffect(() => {
    if (!open) return;
    const el = modal.current?.querySelector<HTMLElement>('[aria-current="step"]');
    el?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [open, at]);
  if (!current) return null;
  const { step, elapsed } = current;
  const count = clips.filter((clip) => clip.step.frame).length;
  const playLabel = ended ? "Restart playback" : playing ? "Pause playback" : "Play steps";
  return (
    <>
      <button
        type="button"
        data-slot="replay-start"
        title="View saved steps without running the test"
        onClick={() => {
          go(
            Math.max(
              0,
              clips.findIndex((clip) => clip.index === index),
            ),
          );
          setOpen(true);
          modal.current?.showModal();
        }}
      >
        <Film size={15} /> Step replay
      </button>
      <dialog
        ref={modal}
        aria-label="Step replay"
        data-slot="replay-dialog"
        onClose={() => {
          setOpen(false);
          setPlaying(false);
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (
            e.metaKey ||
            e.altKey ||
            e.ctrlKey ||
            e.target instanceof HTMLSelectElement ||
            e.target instanceof HTMLInputElement
          )
            return;
          if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
            e.preventDefault();
            go(at + (e.key === "ArrowRight" ? 1 : -1));
          } else if (e.key === "Home" || e.key === "End") {
            e.preventDefault();
            go(e.key === "Home" ? 0 : clips.length - 1);
          } else if (e.key === " " && !(e.target instanceof HTMLButtonElement)) {
            e.preventDefault();
            toggle();
          }
        }}
      >
        {open && (
          <div data-slot="replay-view">
            <header>
              <Film size={19} />
              <div>
                <strong>{item.title}</strong>
                <small>
                  {date} · {item.target} · {count} {count === 1 ? "screenshot" : "screenshots"}
                </small>
              </div>
              <button
                type="button"
                onClick={() => {
                  modal.current?.close();
                  onInspect(current.index);
                }}
              >
                Inspect step <ArrowRight size={14} />
              </button>
              <button
                aria-label="Close replay"
                type="button"
                onClick={() => modal.current?.close()}
              >
                <X />
              </button>
            </header>
            <div data-slot="replay-layout">
              <section data-slot="replay-image" aria-label="Step outcome">
                {step.frame ? (
                  <Frame key={current.index} source={step.frame} label={step.label} />
                ) : (
                  <div>
                    <ImageOff size={26} />
                    <p>No screenshot for this step</p>
                    <strong>{step.label}</strong>
                    {step.from && step.to && (
                      <span>
                        {step.from} → {step.to}
                      </span>
                    )}
                  </div>
                )}
              </section>
              <aside data-slot="replay-detail" data-flow-scroll="" key={current.index}>
                <small>
                  Step {current.index + 1} of {item.steps.length}
                </small>
                <h2>{step.label}</h2>
                <p>
                  <Mark status={step.status} />
                  {statusNames[step.status]}{" "}
                  {step.durationMs !== undefined && " · " + duration(step.durationMs)}
                </p>
                {step.check && (
                  <p>
                    <b>Expected</b> {step.check}
                  </p>
                )}
                {!!step.actions?.length && (
                  <section>
                    <h3>Actions and checks</h3>
                    {step.actions.map((a, i) => {
                      const offset = a.offsetMs;
                      const timed =
                        offset !== undefined &&
                        offset >= 0 &&
                        step.durationMs !== undefined &&
                        offset < step.durationMs;
                      const active =
                        timed &&
                        a.durationMs !== undefined &&
                        elapsed >= offset &&
                        elapsed < offset + a.durationMs;
                      return (
                        <button
                          key={i}
                          type="button"
                          data-active={active}
                          disabled={!timed}
                          onClick={() => {
                            setPlaying(false);
                            seek(current.start + (offset! / step.durationMs!) * current.span);
                          }}
                        >
                          <Mark status={a.status} />
                          <span>{a.label}</span>
                          <small>{duration(a.durationMs)}</small>
                        </button>
                      );
                    })}
                    {step.actionsTruncated && <small>Some actions are omitted.</small>}
                  </section>
                )}
              </aside>
            </div>
            <div data-slot="replay-clips" aria-label="Recorded steps" data-flow-scroll="">
              {clips.map((clip, i) => (
                <button
                  type="button"
                  key={clip.index}
                  aria-label={"Step " + (clip.index + 1) + " · " + clip.step.label}
                  title={clip.step.label}
                  aria-current={i === at ? "step" : undefined}
                  onClick={() => go(i)}
                >
                  {clip.step.frame && <Frame source={clip.step.frame} label="" compact />}
                  <span>
                    <Mark status={clip.step.status} />
                    {clip.index + 1} ·{" "}
                    {duration(clip.step.durationMs) || statusNames[clip.step.status]}
                  </span>
                </button>
              ))}
            </div>
            <footer>
              <button
                type="button"
                aria-label="Previous recorded step"
                onClick={() => go(at - 1)}
                disabled={!at}
              >
                <ChevronLeft />
              </button>
              <button
                type="button"
                aria-label={playLabel}
                title={playLabel}
                data-slot="replay-play"
                onClick={toggle}
              >
                {ended ? <RotateCcw /> : playing ? <Pause /> : <Play />}
              </button>
              <button
                type="button"
                aria-label="Next recorded step"
                onClick={() => go(at + 1)}
                disabled={at === clips.length - 1}
              >
                <ChevronRight />
              </button>
              <span>
                {timestamp(time)} / {timestamp(total)}
              </span>
              <input
                aria-label="Playback position"
                type="range"
                min={0}
                max={total}
                step="any"
                value={time}
                aria-valuetext={timestamp(time) + " · " + step.label}
                onChange={(e) => {
                  setPlaying(false);
                  seek(e.currentTarget.valueAsNumber);
                }}
              />
              <select
                aria-label="Playback pace"
                value={pace}
                onChange={(e) => {
                  const next = e.currentTarget.value as Pace;
                  const clip = makeTrack(item.steps, next).clips[at];
                  if (!clip) return;
                  seek(clip.start + current.fraction * clip.span);
                  setPace(next);
                }}
              >
                <option value="steps">Even steps</option>
                {track.timed &&
                  ["1", "2", "4"].map((rate) => (
                    <option key={rate} value={rate}>
                      {rate}× step time
                    </option>
                  ))}
              </select>
            </footer>
            <p>
              Playback shows each step’s final state. Timed playback uses step durations, including
              captures.
            </p>
          </div>
        )}
      </dialog>
    </>
  );
}
