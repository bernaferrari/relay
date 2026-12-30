import type { FlowCase } from "../model";
type Layout = {
  key: string;
  id: string;
  controls: number;
  disabled: number;
  roles: Record<string, number>;
  item: FlowCase;
  index: number;
  visits: number;
  from: Set<string>;
  to: Set<string>;
  names: Set<string>;
  tests: Set<string>;
};

export function observedLayouts(cases: FlowCase[]) {
  const layouts = new Map<string, Layout>();
  for (const item of cases) {
    const trace = item.observation;
    if (!trace || trace.mode !== "trace") continue;
    let previous: Layout | undefined;
    for (const state of trace.states) {
      const key = JSON.stringify([item.target, trace.platform, trace.build, state.id]);
      const index = item.steps.findIndex(
        (s) =>
          s.startedAt !== undefined &&
          s.durationMs !== undefined &&
          s.startedAt <= state.at &&
          s.startedAt + s.durationMs >= state.at,
      );
      const step = item.steps[index];
      const existing = layouts.get(key);
      const observed: Layout = existing ?? {
        key,
        id: state.id,
        controls: state.controls,
        disabled: state.disabled,
        roles: state.roles,
        item,
        index,
        visits: 0,
        from: new Set(),
        to: new Set(),
        names: new Set(),
        tests: new Set(),
      };
      if (observed.index === -1 && index >= 0) {
        observed.index = index;
        observed.item = item;
      }
      observed.visits++;
      observed.tests.add(item.id);
      // A captured intermediate layout is evidence of a transition, not proof
      // that we reached the declared destination. Only link the step label.
      if (step) observed.names.add(step.label);
      if (previous && previous !== observed) {
        observed.from.add(previous.key);
        previous.to.add(key);
      }
      layouts.set(key, observed);
      previous = observed;
    }
  }
  return [...layouts.values()];
}
