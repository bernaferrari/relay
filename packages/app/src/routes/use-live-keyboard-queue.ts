import { useLayoutEffect, useRef, useState } from "react";
import type { LiveTargetInput } from "../data/live-target-session";

type Queue = { inputs: LiveTargetInput[]; active: boolean; stopped: boolean };
const freshQueue = (): Queue => ({ inputs: [], active: false, stopped: false });
const recoverText = (inputs: LiveTargetInput[]) =>
  inputs
    .map((input) =>
      "text" in input
        ? (input.text ?? "")
        : input.kind === "key"
          ? input.key === "enter"
            ? "\n"
            : `[${input.key}]`
          : "",
    )
    .join("");

/** Batch only characters already waiting for acknowledgement. Never cross
 * a focus/navigation key, a paste, or a recipe variable or secret delimiter. */
function takeInput(inputs: LiveTargetInput[], browser: boolean): LiveTargetInput {
  const first = inputs.shift()!;
  if (!browser || first.kind !== "key" || !("text" in first) || first.text?.length !== 1)
    return first;
  let text = first.text;
  while (inputs.length) {
    const next = inputs[0]!;
    if (next.kind !== "key" || !("text" in next) || next.text?.length !== 1) break;
    const combined = text + next.text;
    if (combined.includes("{{") || combined.startsWith("secret:")) break;
    text = combined;
    inputs.shift();
  }
  return { ...first, text };
}

/** Buffer intended keys, never retry an uncertain mutation, and never carry
 * pending text into a different preview session. Clicks remain fenced by busy. */
export function useLiveKeyboardQueue({
  enabled,
  browser,
  busy,
  scope,
  send,
}: {
  enabled: boolean;
  browser: boolean;
  busy: boolean;
  scope: string;
  send(input: LiveTargetInput): Promise<boolean>;
}) {
  const queue = useRef(freshQueue());
  const paused = useRef(false);
  const latest = useRef({ enabled, busy, send });
  latest.current = { enabled, busy, send };
  const [recovery, setRecovery] = useState<string>();
  const interrupt = (current: Queue, inputs: LiveTargetInput[]) => {
    current.stopped = true;
    current.inputs = [];
    if (inputs.length) {
      paused.current = true;
      setRecovery(recoverText(inputs));
    }
  };
  async function drain() {
    const current = queue.current;
    if (current.active || current.stopped || paused.current) return;
    current.active = true;
    try {
      while (
        current === queue.current &&
        !current.stopped &&
        current.inputs.length &&
        latest.current.enabled &&
        !latest.current.busy
      ) {
        const input = takeInput(current.inputs, browser);
        let delivered = false;
        try {
          delivered = await latest.current.send(input);
        } catch {
          /* Preserve text for explicit human recovery. */
        }
        if (current !== queue.current) return;
        if (!delivered) {
          interrupt(current, [input, ...current.inputs]);
          return;
        }
      }
    } finally {
      current.active = false;
    }
  }
  useLayoutEffect(() => {
    const previous = queue.current;
    interrupt(previous, previous.inputs);
    const current = freshQueue();
    queue.current = current;
    return () => {
      current.stopped = true;
    };
  }, [scope, enabled]);
  useLayoutEffect(() => {
    if (enabled && !busy) void drain();
  });
  return {
    enqueue(input: LiveTargetInput) {
      const current = queue.current;
      if (!enabled || current.stopped || paused.current) return;
      if (current.inputs.length >= 256) {
        interrupt(current, [...current.inputs, input]);
        return;
      }
      current.inputs.push(input);
      void drain();
    },
    recovery,
    clearRecovery() {
      paused.current = false;
      setRecovery(undefined);
      queue.current.stopped = false;
    },
  };
}
