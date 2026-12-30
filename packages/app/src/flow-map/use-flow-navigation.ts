import { useEffect, useMemo, useRef, useState } from "react";
import {
  attention,
  filterCases,
  layout,
  pathFor,
  type FlowCase,
  type Vertex,
  type View,
} from "./model";
import { initialTarget, type History, type ReviewTarget } from "./history";

type Selection = { id: string; step?: number };
export const pageSize = 40;

export function useFlowNavigation({
  name,
  cases,
  history,
  initialReview,
}: {
  name: string;
  cases: FlowCase[];
  history?: History;
  initialReview?: ReviewTarget | "screens" | "quality";
}) {
  const [panel, setPanel] = useState<ReviewTarget | "screens" | "quality" | undefined>(
    initialReview,
  );
  const review = typeof panel === "object" ? panel : undefined;
  const lastReview = useRef<ReviewTarget | undefined>(review);
  function setReview(next?: ReviewTarget) {
    if (next) lastReview.current = next;
    setPanel(next);
  }
  function changeView(next: View | "screens" | "quality") {
    if (next === "quality") {
      setPanel(next);
      return;
    }
    if (review && history && history.current !== review.runId) history.select(review.runId);
    if (next === "screens") {
      setPanel(next);
      return;
    }
    setPanel(undefined);
    setView(next);
    reset();
  }
  const [view, setView] = useState<View>("tree");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [page, setPage] = useState(0);
  const [chosen, setChosen] = useState<Selection>();
  const [solo, setSolo] = useState<string>();
  const [rail, setRail] = useState<boolean | undefined>();
  const [small, setSmall] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = box.current!;
    const update = () => setSmall(element.clientWidth > 0 && element.clientWidth < 760);
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const visibleRail = rail ?? !small;
  const matched = useMemo(() => filterCases(cases, query, filter), [cases, query, filter]);
  const lastPage = Math.max(0, Math.ceil(matched.length / pageSize) - 1);
  const currentPage = Math.min(lastPage, page);
  const pageCases = useMemo(
    () => matched.slice(currentPage * pageSize, (currentPage + 1) * pageSize),
    [currentPage, matched],
  );
  const soloItem = solo ? pageCases.find((t) => t.id === solo) : undefined;
  const scope = soloItem
    ? "Selected test"
    : lastPage > 0
      ? "Page " + (currentPage + 1) + " of " + (lastPage + 1)
      : matched.length < cases.length
        ? "Filtered tests"
        : undefined;
  const graph = useMemo(
    () => layout(name, soloItem ? [soloItem] : pageCases, view, scope, small),
    [name, pageCases, soloItem, view, scope, small],
  );
  const selected = useMemo(() => {
    if (!chosen) return;
    if (chosen.step !== undefined) {
      const leaf = graph.byCase.get(chosen.id);
      return leaf && pathFor(leaf).find((n) => n.kind === "step" && n.index === chosen.step);
    }
    return graph.nodes.find((n) => n.id === chosen.id);
  }, [graph, chosen]);
  const selectedId = selected?.id;
  const request = useMemo(
    () => (chosen && selectedId ? { id: selectedId } : undefined),
    [chosen, selectedId],
  );
  const goCase = (c: FlowCase) => {
    setChosen({ id: "case:" + c.id });
    setRail(true);
  };
  const select = (node: Vertex) => {
    const item = node.tests[0];
    if (node.kind === "step" && !item) return;
    setChosen(node.kind === "step" && item ? { id: item.id, step: node.index } : { id: node.id });
    setRail(true);
  };
  const step = (c: FlowCase, index: number) => {
    setView("paths");
    setChosen({ id: c.id, step: index });
    if (small) setRail(false);
  };
  const trace = (item: FlowCase) => {
    const entering = solo !== item.id;
    setView("paths");
    setSolo(entering ? item.id : undefined);
    if (entering)
      step(
        item,
        Math.max(
          0,
          item.steps.findIndex((s) => attention(s.status)),
        ),
      );
    else setChosen(undefined);
  };
  function reset() {
    setChosen(undefined);
    setSolo(undefined);
  }
  function all() {
    reset();
    setPage(0);
    setQuery("");
    setFilter("all");
  }
  function back() {
    if (selected?.kind === "step" && selected.tests.length === 1 && selected.tests[0]) {
      goCase(selected.tests[0]);
      return;
    }
    reset();
  }
  const openHistory = (item?: FlowCase, index?: number) => {
    if (!history) return;
    const recent = lastReview.current;
    const retained =
      !item &&
      recent &&
      (panel === "quality" || history.current === recent.runId) &&
      history.runs.some((r) => r.id === recent.runId && r.results.has(recent.caseId));
    const next = retained
      ? recent
      : initialTarget(history.runs, cases, history.current, item?.id, index);
    if (next) {
      setReview(next);
      setRail(!small);
    }
  };
  const traceScreen = (item: FlowCase, index: number) => {
    all();
    setPage(Math.floor(cases.indexOf(item) / pageSize));
    setPanel(undefined);
    setSolo(item.id);
    setRail(!small);
    step(item, index);
  };
  const showOnMap = (t: ReviewTarget) => {
    const index = cases.findIndex((c) => c.id === t.caseId);
    if (!history || index < 0) return;
    if (history.current !== t.runId) history.select(t.runId);
    all();
    setPage(Math.floor(index / pageSize));
    setReview(undefined);
    setSolo(t.caseId);
    setView("paths");
    setRail(!small);
    setChosen({ id: t.caseId, step: t.step });
  };
  const source = history?.runs.find((r) => r.id === history.current);
  useEffect(() => {
    if (history?.busy) {
      lastReview.current = undefined;
      setReview(undefined);
      setFilter("all");
      setQuery("");
    }
  }, [history?.busy]);
  return {
    panel,
    review,
    setReview,
    changeView,
    view,
    query,
    setQuery,
    filter,
    setFilter,
    setPage,
    chosen,
    solo,
    setSolo,
    setRail,
    small,
    box,
    visibleRail,
    matched,
    lastPage,
    currentPage,
    pageCases,
    soloItem,
    graph,
    selected,
    request,
    goCase,
    select,
    step,
    trace,
    reset,
    all,
    back,
    openHistory,
    traceScreen,
    showOnMap,
    source,
  };
}
