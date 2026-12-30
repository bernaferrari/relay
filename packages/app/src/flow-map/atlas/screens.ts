import { aggregate, attention, type FlowCase, type FlowStatus, type FlowStep } from "../model";

export type Visit = { item: FlowCase; index: number; step: FlowStep };
type Endpoint = { id: string; name: string };
export type Route = {
  id: string;
  from: Endpoint;
  to: Endpoint;
  visits: [Visit, ...Visit[]];
  status: FlowStatus;
};
export type Screen = Endpoint & {
  target: string;
  incoming: Route[];
  outgoing: Route[];
  captures: Visit[];
  tests: Set<string>;
  reached: boolean;
  issues: number;
};

// Screen names belong to one application target. A test group describes the
// journey, so it must not split a destination used by several groups.
export function buildAtlas(cases: FlowCase[]) {
  const screens = new Map<string, Screen>();
  const routes = new Map<string, Route>();
  const unmapped: FlowCase[] = [];
  function screen(target: string, name: string) {
    const id = JSON.stringify([target, name]);
    const existing = screens.get(id);
    if (existing) return existing;
    const entry: Screen = {
      id,
      name,
      target,
      incoming: [],
      outgoing: [],
      captures: [],
      tests: new Set(),
      reached: false,
      issues: 0,
    };
    screens.set(id, entry);
    return entry;
  }

  for (const item of cases) {
    let missing = item.steps.length === 0;
    for (const [index, step] of item.steps.entries()) {
      if (!step.from || !step.to || item.mismatch || item.unbound) {
        missing = true;
        continue;
      }
      const from = screen(item.target, step.from);
      const to = screen(item.target, step.to);
      const id = JSON.stringify([
        from.id,
        to.id,
        step.key || [item.id, index],
        step.label,
        step.check,
      ]);
      const visit = { item, index, step };
      let route = routes.get(id);
      if (!route) {
        route = {
          id,
          from: { id: from.id, name: from.name },
          to: { id: to.id, name: to.name },
          visits: [visit],
          status: "planned",
        };
        routes.set(id, route);
        from.outgoing.push(route);
        // A same-screen check only needs one entry, even on a repeated path.
        if (to !== from) to.incoming.push(route);
      } else route.visits.push(visit);
      from.tests.add(item.id);
      to.tests.add(item.id);
      // Failures can have diagnostic captures too. A failed action cannot
      // establish that the screenshot shows its intended destination.
      if (step.status === "passed") {
        to.reached = true;
        if (step.frame) to.captures.push(visit);
      }
    }
    if (missing) unmapped.push(item);
  }
  let passed = 0;
  for (const route of routes.values()) {
    const statuses = route.visits.map((v) => v.step.status);
    if (statuses.includes("passed")) passed++;
    const attempted = statuses.filter((s) => s !== "planned" && s !== "skipped");
    route.status = aggregate(attempted.length ? attempted : statuses);
    if (attention(route.status)) {
      screens.get(route.from.id)!.issues++;
      if (route.to.id !== route.from.id) screens.get(route.to.id)!.issues++;
    }
  }
  // Preserve the declared traversal order within each group.
  const ordered = [...screens.values()].sort(
    (a, b) => Number(!!b.captures.length) - Number(!!a.captures.length),
  );
  // Only reorder evidence within a screen. Undated visits and captures
  // from the same run keep their declared order.
  for (const screen of ordered)
    screen.captures.sort((a, b) => (b.item.finishedAt ?? 0) - (a.item.finishedAt ?? 0));
  return { screens: ordered, passed, routes: routes.size, unmapped };
}

export function filterScreens(screens: Screen[], search: string, filter: string) {
  const query = search.trim().toLocaleLowerCase();
  const matches = (s?: string) => s?.toLocaleLowerCase().includes(query);
  return screens.filter((s) => {
    if (filter === "captures" && !s.captures.length) return false;
    if (filter === "issues" && !s.issues) return false;
    if (filter === "unreached" && s.reached) return false;
    if (!query || matches(s.name) || matches(s.target)) return true;
    return [...s.incoming, ...s.outgoing].some((route) =>
      route.visits.some(
        ({ item, step }) =>
          matches(step.key) || matches(step.label) || matches(item.title) || matches(item.group),
      ),
    );
  });
}
