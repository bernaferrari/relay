import { useEffect, useState } from "react";
import { ChevronDown, ArrowUpRight } from "lucide-react";
import { findings } from "../findings";
import { attention, statusNames } from "../model";
import type { Summary } from "./quality";
import type { QualityProps } from "./quality-view";

type Assessment = QualityProps & { data: Summary; focus: Summary["columns"][number] };
export function assess(
  { cases, focus, history }: Pick<Assessment, "cases" | "focus" | "history">,
  now: number,
) {
  const expiry = new Map(history.quarantine?.map((q) => [q.caseId, q]));
  const { run } = focus;
  const issues = cases.flatMap((item) => {
    const result = run.results.get(item.id);
    const entry = expiry.get(item.id);
    if (!result || !attention(result.status)) return [];
    const isolated =
      !!entry &&
      entry.expiresAt > now &&
      result.status === "failed" &&
      result.finding === "assertion";
    return [{ item, result, entry, isolated }];
  });
  const blocking = issues.filter((i) => !i.isolated).length;
  const counts = history.benchmark?.split("/");
  const pending = counts && counts[0] !== counts[1];
  const attempts =
    history.benchmark === "1/1"
      ? "1 attempt recorded"
      : counts &&
        counts.join(" of ") + (counts[1] === "1" ? " attempt" : " attempts") + " recorded";
  const complete =
    !pending && cases.length > 0 && focus.passed === cases.length && run.status === "passed";
  const status = pending
    ? "Series incomplete"
    : blocking
      ? counts
        ? "Selected attempt needs review"
        : "This run needs review"
      : issues.length
        ? "Quarantined failures"
        : (attempts ?? (complete ? "This run passed" : "Partial coverage"));
  return { issues, blocking, status, complete, attempts };
}

export function RunAssessment({ cases, focus, data, history, onReview }: Assessment) {
  const [expanded, expand] = useState(false);
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    if (!history.quarantine?.length) return;
    const timer = setInterval(() => tick(Date.now()), 15000);
    return () => clearInterval(timer);
  }, [history.quarantine]);
  const { issues, status, blocking, attempts } = assess({ cases, focus, history }, now);
  // Progress describes the full recording, even when only a few attempts are in view.
  const layouts = new Set<string>();
  if (attempts) {
    for (const run of history.runs)
      for (const result of run.results.values())
        if (result.initialState && result.status !== "planned") layouts.add(result.initialState);
  }
  const info = [
    attempts
      ? attempts !== status && attempts
      : cases.length === 1
        ? focus.decided
          ? "1 test checked"
          : "Test not checked in this run"
        : `${focus.decided} of ${cases.length} tests checked in this run`,
    layouts.size > 1
      ? `${layouts.size} starting layouts · Compare results within each layout`
      : layouts.size === 1 && "1 starting layout recorded",
    attempts && data.columns.length < history.runs.length && data.columns.length + " shown",
    data.mixed
      ? data.mixed + (data.mixed === 1 ? " test" : " tests") + " with both passes and failures"
      : null,
    data.inconsistent ? data.inconsistent + " varied under matching conditions" : null,
    issues.length > blocking ? issues.length - blocking + " quarantined" : null,
  ].filter(Boolean);
  return (
    <div data-slot="quality-assessment">
      <div>
        <strong>{status}</strong>
        {info.length > 0 && <span>{info.join(" · ")}</span>}
        {issues.length > 0 && (
          <button type="button" aria-expanded={expanded} onClick={() => expand(!expanded)}>
            {expanded ? "Hide issues" : "Inspect issues"} <ChevronDown size={14} />
          </button>
        )}
      </div>
      {expanded &&
        issues.slice(0, 20).map(({ item, result, isolated, entry }) => (
          <button type="button" key={item.id} onClick={() => onReview(item, focus.run.id)}>
            <strong>{item.title}</strong>
            <span>
              {result.finding ? findings[result.finding][0] : statusNames[result.status]}
              {entry && (
                <small>
                  {isolated ? "Quarantined" : entry.expiresAt <= now ? "Expired" : "Blocking"} ·{" "}
                  {entry.reason} · {entry.owner} · {new Date(entry.expiresAt).toLocaleDateString()}
                </small>
              )}
            </span>
            <ArrowUpRight size={14} />
          </button>
        ))}
      {expanded && issues.length > 20 && (
        <p>Showing the first 20 issues. Filter the table for all results.</p>
      )}
      {expanded && history.quarantine?.length ? (
        <p>
          Current project policy applies only to assertion failures. All original verdicts and
          release checks remain visible.
        </p>
      ) : null}
    </div>
  );
}
