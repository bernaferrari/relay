import { useRef, useState } from "react";
import type { RecordingInputOutcome } from "../data/recording-input-outcome";

type Phase = "idle" | "sending" | "recovering" | "capturing" | "stopping";

/** Admission is synchronous, including callbacks from a previous render. Stop
 * can take ownership of a pending input queue, then holds it through inspection
 * and the Stop receipt. Completing an older input must never reopen the queue. */
export function useRecordingActivity() {
  const current = useRef<Phase>("idle");
  const [phase, setPhase] = useState<Phase>("idle");
  const lastInput = useRef<Promise<RecordingInputOutcome>>(Promise.resolve({ kind: "confirmed" }));

  function enter(next: Phase) {
    current.current = next;
    setPhase(next);
  }
  function send(dispatch: () => Promise<RecordingInputOutcome>): Promise<boolean> {
    if (current.current !== "idle" && current.current !== "sending") return Promise.resolve(false);
    enter("sending");
    const queued = lastInput.current.then(dispatch, dispatch);
    lastInput.current = queued;
    return queued
      .then((outcome) => outcome.kind === "confirmed")
      .finally(() => {
        if (current.current === "sending" && lastInput.current === queued) enter("idle");
      });
  }

  async function run(
    operation: "recovering" | "capturing" | "stopping",
    task: () => Promise<unknown>,
  ) {
    if (current.current !== "idle" && !(operation === "stopping" && current.current === "sending"))
      return;
    enter(operation);
    try {
      await task();
    } finally {
      enter("idle");
    }
  }
  return {
    busy: phase !== "idle",
    stopping: phase === "stopping",
    canStop: phase === "idle" || phase === "sending",
    send,
    recover: (task: () => Promise<void>) => run("recovering", task),
    capture: (task: () => Promise<unknown>) => run("capturing", task),
    stop: (task: (outcome: Promise<RecordingInputOutcome>) => Promise<void>) =>
      run("stopping", () => task(lastInput.current)),
  };
}
