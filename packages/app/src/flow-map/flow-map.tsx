import { useFlowNavigation, pageSize } from "./use-flow-navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  CircleHelp,
  ChartNoAxesCombined,
  PanelsTopLeft,
  Folder,
  GitFork,
  History as HistoryIcon,
  ListTree,
  PanelLeft,
  Search,
  Workflow,
  X,
} from "lucide-react";
import { ScreenAtlas } from "./atlas/screen-atlas";
import { QualityView } from "./quality/quality-view";
import { Canvas } from "./canvas";
import { Inspector, TestLine } from "./inspector";
import { attention, groupCases, type FlowCase } from "./model";
import { LoadFrame } from "./frames";
import { RunPicker, RunStrip } from "./run-strip";
import { RunReview } from "./run-review";
import { type History, type ReviewTarget } from "./history";
import "./globals.css";
import "./history/globals.css";

interface Props {
  cases: FlowCase[];
  name: string;
  logo?: string;
  onClose?: () => void;
  history?: History;
  initialReview?: ReviewTarget | "screens" | "quality";
  caseActions?: (item: FlowCase) => ReactNode;
}

function TestGroup({
  name,
  items,
  select,
}: {
  name: string;
  items: FlowCase[];
  select: (t: FlowCase) => void;
}) {
  const [open, setOpen] = useState(true);
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div data-slot="flow-list-section">
      <button
        type="button"
        data-slot="flow-group"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Chevron size={14} />
        <Folder size={15} />
        <span>{name}</span>
        <span>{items.length}</span>
      </button>
      {open &&
        items.map((item) => <TestLine key={item.id} item={item} onClick={() => select(item)} />)}
    </div>
  );
}
function Help() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("focusin", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("focusin", close);
    };
  }, [open]);
  return (
    <div
      data-slot="flow-help"
      ref={ref}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.preventDefault();
          e.stopPropagation();
          setOpen(false);
        }
      }}
    >
      <button
        type="button"
        aria-label="Map controls"
        title="Map controls"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <CircleHelp />
      </button>
      {open && (
        <div data-slot="flow-pop">
          <strong>Canvas controls</strong>
          <p>
            Drag or scroll to pan. Pinch or hold Ctrl while scrolling to zoom. Double-click a test
            to trace its steps.
          </p>
          <span>
            Zoom <kbd>+ / −</kbd>
          </span>
          <span>
            Fit map <kbd>F</kbd>
          </span>
          <span>
            Center selection <kbd>Shift F</kbd>
          </span>
          <span>
            Reset view <kbd>0</kbd>
          </span>
          <p>
            Shared paths join steps with the same route and preceding actions. Dashed lines indicate
            unrun steps. Durations include checks.
          </p>
        </div>
      )}
    </div>
  );
}

export function FlowMap({
  name,
  logo,
  cases,
  onClose,
  caseActions,
  history,
  initialReview,
}: Props) {
  const navigation = useFlowNavigation({ name, cases, history, initialReview });
  const canReview = history?.runs.some((r) => r.results.size > 0);
  const flagged = cases.filter((c) => attention(c.status)).length;
  const passed = cases.filter((c) => c.status === "passed").length;
  const targets = [...new Set(cases.map((c) => c.target))];
  return (
    <LoadFrame.Provider value={history?.loadFrame}>
      <div
        ref={navigation.box}
        data-slot="flow-map"
        data-small={navigation.small}
        onKeyDown={(e) => {
          if (e.key === "Escape" && navigation.panel) {
            e.stopPropagation();
            e.preventDefault();
            if (navigation.review && navigation.small && navigation.visibleRail)
              navigation.setRail(false);
            else navigation.setReview(undefined);
            return;
          }
          if (
            e.key === "Escape" &&
            (navigation.chosen || navigation.solo || (navigation.small && navigation.visibleRail))
          ) {
            e.stopPropagation();
            e.preventDefault();
            if (navigation.small && navigation.visibleRail) navigation.setRail(false);
            else navigation.reset();
          }
        }}
      >
        <header data-slot="flow-header">
          <div data-slot="flow-brand">
            {(!navigation.panel || navigation.review) && (
              <button
                type="button"
                aria-label="Toggle test panel"
                aria-pressed={navigation.visibleRail}
                title="Toggle test panel"
                onClick={() => navigation.setRail(!navigation.visibleRail)}
              >
                <PanelLeft />
              </button>
            )}
            {logo && <img alt="Relay" src={logo} width="24" height="24" />}
            <span data-slot="flow-name">{name}</span>
            <span data-slot="flow-divider">/</span>
            <span data-slot="flow-descriptor">Test map</span>
          </div>
          <div data-slot="flow-switch" role="group" aria-label="Map view">
            <button
              type="button"
              aria-pressed={!navigation.panel && navigation.view === "tree"}
              onClick={() => navigation.changeView("tree")}
            >
              <ListTree />
              Test tree
            </button>
            <button
              type="button"
              aria-pressed={!navigation.panel && navigation.view === "paths"}
              onClick={() => navigation.changeView("paths")}
            >
              <GitFork />
              Paths
            </button>
            {cases.some((c) => c.steps.some((s) => s.from && s.to)) && (
              <button
                type="button"
                aria-pressed={navigation.panel === "screens"}
                onClick={() => navigation.changeView("screens")}
              >
                <PanelsTopLeft /> Screens
              </button>
            )}
            {canReview && (
              <button
                type="button"
                aria-pressed={!!navigation.review}
                onClick={() => {
                  if (!navigation.review)
                    navigation.openHistory(
                      !navigation.panel && navigation.selected?.tests.length === 1
                        ? navigation.selected.tests[0]
                        : undefined,
                      !navigation.panel && navigation.selected?.kind === "step"
                        ? navigation.selected.index
                        : undefined,
                    );
                }}
              >
                <HistoryIcon />
                Run history
              </button>
            )}
            {canReview && (
              <button
                type="button"
                aria-pressed={navigation.panel === "quality"}
                onClick={() => navigation.changeView("quality")}
              >
                <ChartNoAxesCombined /> Quality
              </button>
            )}
          </div>
          <div data-slot="flow-right">
            {history && !navigation.review && navigation.panel !== "quality" && (
              <RunPicker history={history} />
            )}
            {!navigation.panel && <Help />}
            {onClose && (
              <button type="button" aria-label="Close map" title="Close map" onClick={onClose}>
                <X />
              </button>
            )}
          </div>
        </header>
        {history && navigation.review ? (
          <RunReview
            cases={cases}
            history={history}
            target={navigation.review}
            onSelect={(target) => {
              navigation.setReview(target);
              if (navigation.small) navigation.setRail(false);
            }}
            onMap={navigation.showOnMap}
            rail={navigation.visibleRail}
            hide={() => navigation.setRail(false)}
            caseActions={caseActions}
          />
        ) : history && navigation.panel === "quality" ? (
          <div data-slot="flow-body">
            <QualityView
              cases={cases}
              history={history}
              onReview={(item, runId) => {
                navigation.setReview({ caseId: item.id, runId });
                navigation.setRail(!navigation.small);
              }}
            />
          </div>
        ) : (
          <>
            {history && history.runs.length > 1 && (
              <RunStrip
                runs={history.runs}
                current={history.current}
                overview={history.overview}
                busy={history.busy}
                select={(id) => {
                  if (navigation.filter !== "all" || navigation.query) navigation.all();
                  history.select(id || undefined);
                }}
              />
            )}
            {navigation.source?.status === "incomplete" && (
              <p data-slot="history-warning">
                This execution is incomplete. Results cover only the steps that ran.
              </p>
            )}
            {history?.loading && (
              <span data-slot="run-loading" role="status">
                Loading run…
              </span>
            )}
            <div data-slot="flow-body">
              {navigation.panel === "screens" ? (
                <ScreenAtlas
                  cases={cases}
                  onTrace={navigation.traceScreen}
                  onReview={canReview ? navigation.openHistory : undefined}
                />
              ) : (
                <>
                  {navigation.visibleRail && (
                    <>
                      {navigation.small && (
                        <button
                          type="button"
                          data-slot="flow-scrim"
                          aria-label="Return to canvas"
                          onClick={() => navigation.setRail(false)}
                        />
                      )}
                      <aside data-slot="flow-panel" aria-label="Test panel">
                        {navigation.selected ? (
                          <Inspector
                            key={navigation.selected.id}
                            node={navigation.selected}
                            matches={navigation.matched}
                            history={history}
                            review={navigation.openHistory}
                            follow={(item, index) => {
                              navigation.setPage(
                                Math.floor(navigation.matched.indexOf(item) / pageSize),
                              );
                              navigation.setSolo(item.id);
                              navigation.step(item, index);
                            }}
                            onBack={navigation.back}
                            goCase={navigation.goCase}
                            onStep={navigation.step}
                            onTrace={navigation.trace}
                            caseActions={caseActions}
                            tracing={!!navigation.soloItem}
                            onClose={() => navigation.setRail(false)}
                          />
                        ) : (
                          <>
                            <div data-slot="flow-panel-head">
                              <div data-slot="flow-heading">
                                <h2>Tests</h2>
                                <span>{cases.length}</span>
                                <button
                                  type="button"
                                  data-slot="flow-mobile"
                                  aria-label="Close panel"
                                  onClick={() => navigation.setRail(false)}
                                >
                                  <X />
                                </button>
                              </div>
                              <div data-slot="flow-search">
                                <Search size={15} />
                                <input
                                  type="search"
                                  placeholder="Find tests or steps"
                                  aria-label="Find tests or steps"
                                  value={navigation.query}
                                  onChange={(e) => {
                                    navigation.reset();
                                    navigation.setPage(0);
                                    navigation.setQuery(e.target.value);
                                  }}
                                />
                              </div>
                              <div data-slot="flow-filter">
                                <select
                                  aria-label="Filter tests by outcome"
                                  value={navigation.filter}
                                  onChange={(e) => {
                                    navigation.reset();
                                    navigation.setPage(0);
                                    navigation.setFilter(e.target.value);
                                  }}
                                >
                                  <option value="all">All results</option>
                                  <option value="attention">Needs attention ({flagged})</option>
                                  <option value="passed">Passed ({passed})</option>
                                  <option value="planned">Not run</option>
                                  <option value="skipped">Skipped</option>
                                </select>
                                <ChevronsUpDown size={14} />
                              </div>
                            </div>
                            <div data-flow-scroll="" data-slot="flow-list">
                              {[...groupCases(navigation.pageCases)].map(([group, items]) => (
                                <TestGroup
                                  key={
                                    group +
                                    navigation.query +
                                    navigation.filter +
                                    navigation.currentPage
                                  }
                                  name={group}
                                  items={items}
                                  select={navigation.goCase}
                                />
                              ))}
                            </div>
                            {navigation.lastPage > 0 && (
                              <div data-slot="flow-sequence">
                                <button
                                  type="button"
                                  disabled={navigation.currentPage === 0}
                                  aria-label="Previous tests"
                                  onClick={() => navigation.setPage(navigation.currentPage - 1)}
                                >
                                  ←
                                </button>
                                <span>
                                  {navigation.currentPage * pageSize + 1}–
                                  {navigation.currentPage * pageSize + navigation.pageCases.length}{" "}
                                  of {navigation.matched.length}
                                </span>
                                <button
                                  type="button"
                                  disabled={navigation.currentPage === navigation.lastPage}
                                  aria-label="Next tests"
                                  onClick={() => navigation.setPage(navigation.currentPage + 1)}
                                >
                                  →
                                </button>
                              </div>
                            )}
                            <div data-slot="flow-footer">
                              <span>
                                <Workflow size={15} />
                                {targets.length === 1 ? targets[0] : targets.length + " targets"}
                              </span>
                              <span>
                                {passed} of {cases.length} passed
                              </span>
                            </div>
                          </>
                        )}
                      </aside>
                    </>
                  )}
                  <div data-slot="flow-board">
                    {(navigation.soloItem || navigation.filter !== "all" || navigation.query) && (
                      <button
                        type="button"
                        data-slot="flow-chip"
                        aria-label="Clear map filters"
                        onClick={navigation.all}
                      >
                        {navigation.soloItem?.title ??
                          navigation.matched.length +
                            (navigation.matched.length === 1
                              ? " matching test"
                              : " matching tests")}
                        <X size={15} />
                      </button>
                    )}
                    {navigation.pageCases.length ? (
                      <Canvas
                        key={JSON.stringify([
                          navigation.view,
                          navigation.query,
                          navigation.filter,
                          navigation.soloItem?.id,
                          navigation.currentPage,
                          navigation.small,
                        ])}
                        graph={navigation.graph}
                        selected={navigation.selected}
                        request={navigation.request}
                        onSelect={navigation.select}
                        onOpen={(n) =>
                          n.kind === "case" && n.tests[0]?.steps.length
                            ? navigation.trace(n.tests[0])
                            : navigation.select(n)
                        }
                      />
                    ) : (
                      <div data-slot="flow-empty">
                        <Search />
                        <strong>
                          {cases.length ? "No matching tests" : "No tests in this project"}
                        </strong>
                        {!!cases.length && (
                          <button type="button" data-slot="flow-primary" onClick={navigation.all}>
                            Clear filters
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          </>
        )}
      </div>
    </LoadFrame.Provider>
  );
}
