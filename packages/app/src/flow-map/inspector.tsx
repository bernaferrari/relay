import type { History } from "./history";
import { runLabel, dateLabel } from "./history";
import { History as Clock } from "lucide-react";
import { Frame } from "./frames";
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CornerDownRight,
  GitFork,
  Network,
  Route,
  X,
} from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { Mark } from "./cards";
import {
  duration,
  routesFrom,
  statusNames,
  type FlowCase,
  type FlowStep,
  type Vertex,
} from "./model";

export function TestLine({ item, onClick }: { item: FlowCase; onClick: () => void }) {
  return (
    <button
      type="button"
      data-slot="flow-line"
      onClick={onClick}
      title={item.title + " · " + item.target}
    >
      <Mark status={item.status} />
      <span>{item.title}</span>
      <ChevronRight size={14} />
    </button>
  );
}

function StepDetail({ step }: { step: FlowStep }) {
  return (
    <div data-slot="flow-check">
      {!!step.from && !!step.to && (
        <span data-slot="flow-transition">
          <span>{step.from}</span>
          <ArrowRight size={13} />
          <span>{step.to}</span>
        </span>
      )}
      {!!step.check && (
        <p>
          <span data-slot="flow-expectation">Expected result</span>
          {step.check}
        </p>
      )}
      {step.key && (
        <span data-slot="flow-code">
          Route <code>{step.key}</code>
        </span>
      )}
      {!!step.actions?.length && (
        <ol aria-label="Actions and checks">
          {step.actions.map((action, i) => (
            <li key={i}>
              <Mark status={action.status} />
              <span>{action.label}</span>
              <span>{duration(action.durationMs)}</span>
            </li>
          ))}
        </ol>
      )}
      {!step.check && !step.actions?.length && !step.key && (
        <p>
          {statusNames[step.status]}
          {step.durationMs !== undefined ? " in " + duration(step.durationMs) : ""}
        </p>
      )}
    </div>
  );
}

type Props = {
  node: Vertex;
  matches: FlowCase[];
  history?: History;
  review: (item: FlowCase, index?: number) => void;
  follow: (item: FlowCase, index: number) => void;
  onBack: () => void;
  goCase: (item: FlowCase) => void;
  onTrace: (item: FlowCase, index?: number) => void;
  onStep: (item: FlowCase, index: number) => void;
  caseActions?: (item: FlowCase) => ReactNode;
  tracing: boolean;
  onClose: () => void;
};
export function Inspector({
  node,
  matches,
  history,
  review,
  follow,
  onBack,
  goCase,
  onTrace,
  onStep,
  caseActions,
  tracing,
  onClose,
}: Props) {
  const item = node.tests[0];
  const step = node.kind === "step" ? item?.steps[node.index] : undefined;
  const routes = useMemo(() => routesFrom(matches, node), [matches, node]);
  const [opened, setOpened] = useState<number | undefined>(undefined);
  if (!item) return null;
  const single = node.tests.length === 1;
  const runs = history?.runs.filter((r) => r.results.has(item.id)) ?? [];
  const isCase = node.kind === "case";
  const title = step?.label ?? node.title;
  return (
    <>
      <div data-slot="flow-back">
        <button type="button" onClick={onBack}>
          <ArrowLeft size={15} />
          {step && single ? "Test details" : "All tests"}
        </button>
        <button
          data-slot="flow-mobile"
          aria-label="Close inspector"
          type="button"
          onClick={onClose}
        >
          <X />
        </button>
      </div>
      <div data-flow-scroll="">
        <div data-slot="flow-detail">
          <span data-slot="flow-detail-category">
            {node.scope ??
              (isCase
                ? item.group
                : step
                  ? "Step " + (node.index + 1)
                  : node.kind === "group"
                    ? "Test group"
                    : "Project")}
          </span>
          <h2>{title}</h2>
          <div data-slot="flow-stats">
            <Mark status={node.status} />
            {statusNames[node.status]}
            {isCase ? (
              <>
                <span>{item.target}</span>
                {item.durationMs !== undefined && <span>{duration(item.durationMs)}</span>}
              </>
            ) : single && step ? (
              <span>{duration(step.durationMs)}</span>
            ) : (
              <span>{node.tests.length} tests</span>
            )}
          </div>
          {step && single && step.frame && (
            <Frame key={step.frame} label={step.label} source={step.frame} />
          )}
          {step && single && <StepDetail step={step} />}
          {step && !single && (
            <>
              {step.key && <StepDetail step={{ ...step, actions: undefined }} />}
              <p data-slot="flow-caption">Choose a test below to inspect its actions and timing.</p>
            </>
          )}
          {isCase && !!item.executions && (
            <p data-slot="flow-caption">
              {item.executions === 1
                ? "1 execution"
                : "Latest of " + item.executions + " executions"}
              {item.finishedAt
                ? " · " +
                  new Date(item.finishedAt).toLocaleString(undefined, {
                    month: "short",
                    day: "numeric",
                    hour: "numeric",
                    minute: "2-digit",
                  })
                : ""}
            </p>
          )}
          {single && step && (
            <div data-slot="flow-sequence">
              <button
                type="button"
                disabled={!node.index}
                aria-label="Previous step"
                onClick={() => onStep(item, node.index - 1)}
              >
                <ArrowLeft />
              </button>
              <span>
                Step {node.index + 1} of {item.steps.length}
              </span>
              <button
                type="button"
                aria-label="Next step"
                disabled={node.index + 1 === item.steps.length}
                onClick={() => onStep(item, node.index + 1)}
              >
                <ArrowRight />
              </button>
            </div>
          )}
          {single && (step || isCase) && !!runs.length && (
            <button
              type="button"
              data-slot="open-review"
              onClick={() => review(item, step ? node.index : undefined)}
            >
              <Clock size={15} />
              View run history <span>{runs.length}</span>
            </button>
          )}
          {isCase && runs.length > 1 && (
            <div data-slot="review-recent">
              {runs.slice(0, 3).map((r) => (
                <button
                  type="button"
                  key={r.id}
                  title={runLabel(r, r.results.get(item.id))}
                  aria-pressed={history?.current === r.id}
                  disabled={history?.busy}
                  onClick={() => history?.select(r.id)}
                >
                  <Mark status={r.results.get(item.id)!.status} />
                  {dateLabel(r)}
                  <span>{duration(r.results.get(item.id)?.durationMs)}</span>
                </button>
              ))}
            </div>
          )}
          {isCase && item.steps.length > 0 && (
            <button type="button" data-slot="flow-primary" onClick={() => onTrace(item)}>
              {tracing ? <Network /> : <Route />}
              {tracing ? "Show all paths" : "Trace this test"}
            </button>
          )}
          {isCase && caseActions && <div data-slot="flow-case-actions">{caseActions(item)}</div>}
          {isCase && item.mismatch && (
            <p data-slot="flow-notice">
              The recorded steps differ from the saved path. Only recorded steps are shown.
            </p>
          )}
          {isCase && item.unbound && (
            <p data-slot="flow-caption">
              This run predates saved paths. Choose Planned paths to see the current checks.
            </p>
          )}
          {isCase && item.truncated && (
            <p data-slot="flow-notice">
              The recorded path is truncated. Open the run for the full result.
            </p>
          )}
        </div>
        {isCase ? (
          <div data-slot="flow-steps">
            <h3>
              Steps <span>{item.steps.length}</span>
            </h3>
            {!item.steps.length && (
              <p data-slot="flow-caption">
                No steps available. Run this test or add a path in relay.map.json.
              </p>
            )}
            {item.steps.map((s, i) => (
              <div key={i} data-slot="flow-step" data-open={opened === i}>
                <button
                  type="button"
                  data-slot="flow-step-title"
                  aria-expanded={opened === i}
                  onClick={() => setOpened(opened === i ? undefined : i)}
                >
                  <Mark status={s.status} />
                  <span>{s.label}</span>
                  <span data-slot="flow-time">{duration(s.durationMs)}</span>
                  {opened === i ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                </button>
                {opened === i && (
                  <>
                    <StepDetail step={s} />
                    <button type="button" data-slot="flow-jump" onClick={() => onStep(item, i)}>
                      <CornerDownRight size={14} />
                      Show on canvas
                    </button>
                  </>
                )}
              </div>
            ))}
          </div>
        ) : (
          <div data-slot="flow-related">
            <h3>
              <GitFork size={14} />
              {step ? "Tests using this step" : "Tests"} <span>{node.tests.length}</span>
            </h3>
            {node.tests.map((t) => {
              const related = t.steps[node.index];
              return (
                <div key={t.id}>
                  <TestLine item={t} onClick={() => goCase(t)} />
                  {step && !single && related && (
                    <div data-slot="flow-related-meta">
                      <Mark status={related.status} />
                      {statusNames[related.status]} {duration(related.durationMs)}
                    </div>
                  )}
                </div>
              );
            })}
            {!!routes.length && (
              <>
                <h3>
                  <CornerDownRight size={14} />
                  Actions from {step?.to}
                </h3>
                {routes.map(({ item, index }) => (
                  <button
                    type="button"
                    key={JSON.stringify([item.id, index])}
                    data-slot="flow-line"
                    onClick={() => follow(item, index)}
                  >
                    <span data-slot="flow-route">
                      {item.steps[index]?.label}
                      <span data-slot="flow-caption">{item.title}</span>
                    </span>
                    <ChevronRight size={14} />
                  </button>
                ))}
              </>
            )}
          </div>
        )}
      </div>
    </>
  );
}
