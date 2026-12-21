import { useEffect, useRef, useState } from "react";
import type { RecordingCondition } from "../data/recording-product-service";
import type { AccessibilityInspection } from "../data/talkback-overlay";
import { conditionTextSuggestions, suggestedCheck } from "../data/recording-condition-suggestions";

type Observation = { text: readonly string[]; count: number; url?: string };

export function useSuggestedCheck(
  inspection: AccessibilityInspection,
  count: number,
  url: string | undefined,
  connected: boolean,
  ready: boolean,
  submit: (condition: RecordingCondition) => void,
) {
  const text = inspection.conditionSuggestions ?? conditionTextSuggestions(inspection.overlayItems);
  const stable = useRef<Observation | undefined>(undefined);
  const [before, setBefore] = useState<Observation>();
  useEffect(() => {
    if (!connected) {
      stable.current = undefined;
      setBefore(undefined);
    } else if (ready && text.length) stable.current = { text, count, url };
  }, [connected, ready, text, count, url]);

  const changed = connected && ready && before && count === before.count + 1;
  const added = changed ? suggestedCheck(before.text, text) : undefined;
  // A newly loaded or truncated tree is not proof that a label disappeared.
  // Only suggest a wait if the remainder of the screen stayed stable.
  const removed =
    changed &&
    !added &&
    before.url === url &&
    text.length >= 2 &&
    before.text.length === text.length + 1 &&
    text.every((label) => before.text.includes(label))
      ? suggestedCheck(text, before.text)
      : undefined;
  const candidate = added ?? removed;
  return {
    text,
    remember: () => setBefore(stable.current?.count === count ? stable.current : undefined),
    suggestion: candidate
      ? {
          text: candidate,
          gone: Boolean(removed),
          navigated: Boolean(before?.url && url && before.url !== url),
          dismiss: () => setBefore(undefined),
          accept: () => {
            setBefore(undefined);
            submit({ kind: removed ? "gone" : "check", text: candidate, timeoutMs: 10000 });
          },
        }
      : undefined,
  };
}
