import { useMemo, useState } from "react";
import { ArrowRight, ChevronRight, Scan } from "lucide-react";
import type { FlowCase } from "../model";
import type { Navigation } from "./screen-details";
import { observedLayouts } from "./observed";

export function ObservedLayouts({ cases, onTrace, onReview }: Navigation & { cases: FlowCase[] }) {
  const layouts = useMemo(() => observedLayouts(cases), [cases]);
  const [limit, more] = useState(16);
  const [onlyOne, setOnlyOne] = useState(false);
  if (!layouts.length) return null;
  const items = onlyOne ? layouts.filter((l) => l.tests.size === 1) : layouts;
  const edges = layouts.reduce((n, l) => n + l.to.size, 0);
  return (
    <details
      data-slot="atlas-observed"
      open={!cases.some((item) => item.steps.some((s) => s.from && s.to))}
    >
      <summary>
        <Scan size={16} /> {layouts.length} observed {layouts.length === 1 ? "layout" : "layouts"}{" "}
        <span>{edges} transitions</span>
        <ChevronRight size={14} />
      </summary>
      <p>
        Grouped by visible control structure. Layouts can include intermediate states and dialogs.
        Similar layouts may belong to different screens.
      </p>
      <label>
        <input
          type="checkbox"
          checked={onlyOne}
          onChange={(e) => setOnlyOne(e.currentTarget.checked)}
        />{" "}
        Covered by only one test
      </label>
      {items.slice(0, limit).map((l) => {
        const roles = Object.entries(l.roles)
          .filter(([role]) => role !== "group" && role !== "text")
          .sort((a, b) => b[1] - a[1])
          .slice(0, 3);
        const names = [...l.names];
        return (
          <button
            type="button"
            key={l.key}
            disabled={l.index < 0}
            onClick={() => (onReview ?? onTrace)(l.item, l.index)}
          >
            <span>
              <strong>{names.length ? names[0] : "Between steps"}</strong>
              {names.length > 1 ? " +" + (names.length - 1) : ""} · {l.id.slice(0, 8)}
              <small>
                {l.controls} controls · {l.disabled} disabled
                {roles.map(([role, n]) => " · " + role + " × " + n).join("")}
              </small>
            </span>
            <span>
              {l.tests.size} {l.tests.size === 1 ? "test" : "tests"}
              <small>
                {l.from.size} in · {l.to.size} out
              </small>
            </span>
            <ArrowRight size={14} />
          </button>
        );
      })}
      {!items.length && <p>Every observed layout appears in more than one test.</p>}
      {items.length > limit && (
        <button type="button" onClick={() => more((n) => n + 16)}>
          Show more layouts
        </button>
      )}
    </details>
  );
}
