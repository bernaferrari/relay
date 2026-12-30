import {
  Check,
  CircleAlert,
  CircleDashed,
  CirclePause,
  CircleX,
  Clock3,
  CornerDownRight,
  Folder,
  Layers3,
  Monitor,
  Workflow,
  X,
} from "lucide-react";
import type { CSSProperties } from "react";
import { Frame } from "./frames";
import type { FlowStatus, Vertex } from "./model";
import { duration, statusNames } from "./model";

export function Mark({ status }: { status: FlowStatus }) {
  const Icon =
    status === "passed"
      ? Check
      : status === "failed"
        ? X
        : status === "running"
          ? Clock3
          : status === "skipped"
            ? CirclePause
            : status === "planned"
              ? CircleDashed
              : status === "cancelled"
                ? CircleX
                : CircleAlert;
  return (
    <span
      data-slot="flow-mark"
      data-result={status}
      role="img"
      aria-label={statusNames[status]}
      title={statusNames[status]}
    >
      <Icon size={14} aria-hidden strokeWidth={status === "passed" ? 3 : 2} />
    </span>
  );
}

export function Card({ node }: { node: Vertex }) {
  const { kind, tests, title, status } = node;
  const item = tests[0];
  const step = item?.steps[node.index];
  if (kind === "root" || kind === "group") {
    const passed = tests.filter((c) => c.status === "passed").length;
    const targets = [...new Set(tests.map((t) => t.target))];
    const Icon = kind === "group" ? Folder : targets.length === 1 ? Monitor : Layers3;
    return (
      <>
        <span data-flow-row="" data-slot="flow-card-meta">
          <span data-slot="flow-card-icon">
            <Icon size={kind === "group" ? 17 : 20} />
          </span>
          <span>
            {node.scope ??
              (kind === "root"
                ? targets.length === 1
                  ? targets[0]
                  : targets.length + " targets"
                : tests.length === 1
                  ? "1 test"
                  : tests.length + " tests")}
          </span>
        </span>
        <strong>{title}</strong>
        {kind === "root" ? (
          <span data-flow-row="" data-slot="flow-card-summary">
            <Mark status={status} />
            {passed} of {tests.length} passed
          </span>
        ) : (
          <span data-slot="flow-segments" aria-hidden>
            {tests.map((t) => (
              <i key={t.id} data-result={t.status} />
            ))}
          </span>
        )}
      </>
    );
  }
  if (!item) return null;
  if (kind === "case") {
    const preview =
      item.steps.find((s) => s.status === "failed" && s.frame) ?? item.steps.find((s) => s.frame);
    return (
      <>
        <span data-flow-row="">
          {preview?.frame ? (
            <Frame
              key={preview.frame}
              source={preview.frame}
              label={"Capture after " + preview.label}
              compact
            />
          ) : (
            <Mark status={status} />
          )}
          <strong>{title}</strong>
          {preview?.frame && <Mark status={status} />}
        </span>
        <span data-flow-row="" data-slot="flow-card-foot">
          <Workflow size={13} />
          {item.steps.length
            ? item.steps.length + " step" + (item.steps.length === 1 ? "" : "s")
            : statusNames[status]}
          <span data-slot="flow-time">
            {duration(item.durationMs) || (item.steps.length ? statusNames[status] : "")}
          </span>
        </span>

        {item.steps.some((s) => s.durationMs !== undefined) && item.steps.length < 64 && (
          <span aria-hidden="true" data-slot="case-duration">
            {item.steps.map((s, i) => (
              <i
                key={i}
                data-result={s.status}
                title={s.label + " · " + (duration(s.durationMs) || statusNames[s.status])}
                style={{ "--weight": Math.max(1, s.durationMs ?? 0) } as CSSProperties}
              />
            ))}
          </span>
        )}
      </>
    );
  }
  const times = tests.flatMap((t) => t.steps[node.index]?.durationMs ?? []);
  return (
    <>
      <span data-flow-row="" data-slot="flow-card-meta">
        <span>{String(node.index + 1).padStart(2, "0")}</span>
        <span data-slot="flow-card-state">{step?.from ?? item.group}</span>
        <Mark status={status} />
      </span>
      {node.previews && (
        <span data-slot="flow-step-previews">
          {node.previews.map(({ id, frame, label }) => (
            <span key={id} title={label}>
              <Frame source={frame} label={label + " · " + title} compact />
            </span>
          ))}
        </span>
      )}
      <strong>{title}</strong>
      <span data-flow-row="" data-slot="flow-card-foot">
        {step?.to && (
          <>
            <CornerDownRight size={13} />
            <span data-slot="flow-card-state">{step.to}</span>
          </>
        )}
        <span data-slot="flow-time">
          {tests.length > 1
            ? tests.length + " tests"
            : times.length
              ? duration(times[0])
              : statusNames[status]}
        </span>
      </span>
    </>
  );
}
