import { readFile, writeFile } from "node:fs/promises";
import { extname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { Report } from "e2e";
import { journeys, routes } from "../examples/cursor-ide/navigation.js";
import { challenge } from "../examples/cursor-ide/telemetry.js";
import { mapStyles, navigationPanel } from "./ide-map.js";
import { approveFrames, collectFrames, type FrameSource } from "./ide-frame-evidence.js";
import { runnerVersion, sha } from "../src/fleet-plan.js";
import { readEvidence } from "../src/fleet-report.js";

const catalog = Object.values(journeys);
type Route = (typeof routes)[keyof typeof routes];
type Result = Report["run"]["results"][number];
type Step = Result["attempts"][number]["steps"][number];

// Neither locator descriptions nor free-form labels belong in a shareable report.
const actions = new Map([
  ["app.open", "Open application"],
  ["app.screenshot", "Capture screen"],
  ["app.snapshot", "Read interface"],
  ["locator.tap", "Click control"],
  ["locator.click", "Click control"],
  ["locator.fill", "Fill field"],
  ["locator.press", "Press key"],
  ["locator.textContent", "Read text"],
  ["locator.isVisible", "Read visibility"],
  ["locator.count", "Count matches"],
  ["locator.hover", "Hover over control"],
  ["desktop.keyboard.press", "Press key"],
  ["desktop.keyboard.type", "Type text"],
  ["expect.toBeVisible", "Check visibility"],
  ["expect.toBeHidden", "Check hidden state"],
  ["expect.toBeEnabled", "Check enabled state"],
  ["expect.toBeDisabled", "Check disabled state"],
  ["expect.toBeChecked", "Check selection"],
  ["expect.toHaveValue", "Check field value"],
  ["expect.toHaveText", "Check exact text"],
  ["expect.toContainText", "Check text"],
  ["expect.toHaveCount", "Check count"],
]);

// A locator can contain the prompt, local paths or unrelated window text.
// Match only known controls and always return a fixed public description.
const controls: [RegExp, string][] = [
  [/name: "Agent"\) >> getByText/, "Agent reply"],
  [/name: "Chat transcript"\) >> getByText/, "Sent request"],
  [/name: "Chat transcript"/, "Transcript"],
  [/name: "Prompt"/, "Prompt"],
  [/name: "Send message"/, "Send message"],
  [/name: "Run on Cloud"/, "Cloud selection"],
  [/name: "New Chat"/, "New Chat"],
  [/name: "New Project"/, "New Project"],
  [/name: "Create Project"/, "Create Project"],
  [/name: "Close"/, "Close"],
  [/name: "Discard Changes"/, "Discard Changes"],
  [/name: "Keep Editing"/, "Keep Editing"],
  [/Discard unsaved changes/, "Discard confirmation"],
  [/name: "Relay Signal Lab /, "Demo project"],
  [/name: "Relay unsaved test project"/, "Unsaved draft"],
  [/Rename project|Name\|New Project/, "Project name"],
  [/Empty Workspace/, "Empty Workspace"],
  [/\^Repositories: /, "Repository picker"],
  [/getByText\("Optional"/, "Optional repositories"],
  [/Start from scratch/, "Scratch workspace"],
  [/select project/, "Workspace picker"],
  [/Search repos/, "Workspace search"],
  [/\^Branch /, "Branch picker"],
  [/select operating system/, "Operating system"],
  [/select environment/, "Environment"],
  ...["Ubuntu", "macOS", "Windows", "This Mac", "Cloud"].map(
    (name) => [new RegExp('name: "' + name + '"'), name] as [RegExp, string],
  ),
];

function actionLabel(step: Step) {
  const action = actions.get(step.api);
  if (!action) return "Other runner action";
  const control = controls.find(([pattern]) => pattern.test(step.label))?.[1];
  return control ? control + " · " + action : action;
}

type Timing = { ms: number; offset: number; passed: boolean };
type Trace = Timing & {
  label: string;
  route?: Route;
  children: Trace[];
  answer?: string;
  cancelled?: boolean;
  skipped?: boolean;
  frame?: string;
};
export type RecordSummary = {
  benchmark?: {
    launchMode: "standard" | "background";
    environment?: { build: string; platform: string; initialState: string };
    blocked?: boolean;
  };
  digest: string;
  startedAt: number;
  date: string;
  status: Report["run"]["status"];
  ms: number;
  passed: boolean;
  tests: Trace[];
  captures: FrameSource[];
};

function requireEvidence(condition: unknown): asserts condition {
  if (!condition) throw Error("Expected a complete macOS IDE report from the pinned E2E runner.");
}

function timestamp(value: string) {
  const date = Date.parse(value);
  requireEvidence(
    typeof value === "string" && Number.isFinite(date) && new Date(date).toISOString() === value,
  );
  return date;
}

function duration(ms: number) {
  requireEvidence(Number.isFinite(ms) && ms >= 0 && ms <= Number.MAX_SAFE_INTEGER / 10_000);
  return ms;
}

// Only reproduce locally computed, synthetic data. Never print locator text.
function checkedAnswer(steps: readonly Step[], live: boolean) {
  const transcript = 'getByRole("group", name: "Chat transcript") >> ';
  const agent = transcript + 'getByRole("group", name: "Agent") >> ';
  function visibleIn(route: Route) {
    return steps
      .filter(
        (s) =>
          s.parent !== undefined &&
          steps[s.parent].label === route.action &&
          s.api === "expect.toBeVisible" &&
          s.status === "passed",
      )
      .map((s) => s.label);
  }
  const replies = visibleIn(routes.result);
  const id = replies[0]?.match(/getByText\("Run ([0-9A-F]{8}) /)?.[1];
  requireEvidence(id);
  const { prompt, answer } = challenge(id);
  requireEvidence(
    replies.includes(agent + "getByText(" + JSON.stringify(answer) + ")") &&
      visibleIn(live ? routes.send : routes.reopenChat).includes(
        transcript + "getByText(" + JSON.stringify(prompt) + ")",
      ) &&
      (!live ||
        visibleIn(routes.projectCloud).includes('getByRole("combobox", name: "Run on Cloud")')),
  );
  return answer;
}

function trace(row: Result, interrupted: boolean): Trace {
  const journey = catalog.find((j) => j.title === row.titlePath.at(-1));
  const [attempt] = row.attempts;
  const passed = row.status === "passed";
  const cancelled = interrupted && row.status === "interrupted";
  if (interrupted && row.status === "skipped") {
    requireEvidence(
      journey &&
        row.kind === "test" &&
        row.platform === "macos" &&
        row.skip?.cause === "infrastructure-unavailable" &&
        !row.attempts.length,
    );
    return { label: journey.title, passed: false, skipped: true, ms: 0, offset: 0, children: [] };
  }
  requireEvidence(
    journey &&
      row.kind === "test" &&
      row.platform === "macos" &&
      row.attempts.length === 1 &&
      attempt.index === 0 &&
      attempt.status === row.status &&
      (passed || row.status === "failed" || cancelled) &&
      !row.expectedFailure &&
      !attempt.expectedFailure &&
      !attempt.skip &&
      !row.skip &&
      Array.isArray(attempt.steps) &&
      (!passed ||
        (attempt.cleanup === "complete" && !attempt.error && attempt.secondaryErrors.length === 0)),
  );
  const root: Trace = {
    label: journey.title,
    passed,
    cancelled,
    ms: duration(attempt.durationMs),
    offset: 0,
    children: [],
  };
  const groups = new Map<number, { node: Trace; start: number }>();
  const start = timestamp(attempt.startedAt);
  const steps: readonly Step[] = attempt.steps;
  for (const [i, step] of steps.entries()) {
    const parent = step.parent === undefined ? { node: root, start } : groups.get(step.parent);
    requireEvidence(
      parent &&
        step.index === i &&
        typeof step.api === "string" &&
        (step.status === "passed" ||
          step.status === "failed" ||
          (cancelled && step.status === "cancelled")) &&
        (!passed || (step.status === "passed" && !step.error)),
    );
    const when = timestamp(step.startedAt);
    const node: Trace = {
      label: actionLabel(step),
      ms: duration(step.durationMs),
      offset: Math.max(0, when - parent.start),
      passed: step.status === "passed",
      cancelled: step.status === "cancelled",
      children: [],
    };
    if (step.api === "test.step" || step.kind === "step") {
      const expected = routes[journey.steps[groups.size]];
      requireEvidence(
        step.api === "test.step" &&
          step.kind === "step" &&
          step.parent === undefined &&
          expected &&
          step.label === expected.action,
      );
      node.route = expected;
      node.label = expected.action;
      groups.set(step.index, { node, start: when });
    }
    parent.node.children.push(node);
  }
  if (passed) {
    requireEvidence(groups.size === journey.steps.length);
    // Capturing a frame alone does not prove that an action or check ran.
    for (const index of groups.keys()) {
      requireEvidence(steps.some((s) => s.parent === index && s.api !== "app.screenshot"));
    }
    if (journey.steps.some((key) => key === "result")) {
      root.answer = checkedAnswer(attempt.steps, journey === journeys.send);
    }
  }
  return root;
}

export function parseIDEReport(bytes: Buffer, seen: Set<string>, forMap = false): RecordSummary {
  const report: Report = JSON.parse(bytes.toString("utf8"));
  const { run } = report;
  requireEvidence(
    report.schemaVersion === "report-1" &&
      run.specVersion === "0.1" &&
      run.runner.name === "e2e" &&
      run.runner.version === runnerVersion &&
      typeof run.id === "string" &&
      run.id.trim() &&
      !seen.has(run.id) &&
      run.targets.length === 1 &&
      run.targets[0].platform === "macos" &&
      !run.carried &&
      !run.merge &&
      run.serialGroups.length === 0 &&
      timestamp(run.startedAt) <= timestamp(run.finishedAt) &&
      run.durationMs !== undefined &&
      Array.isArray(run.results) &&
      run.results.length > 0,
  );
  seen.add(run.id);
  const tests: Trace[] = [];
  const ids = new Set<string>();
  const interrupted = forMap && run.status === "interrupted";
  const selectedTitles = new Set<string>();
  for (const result of run.results) {
    requireEvidence(
      Array.isArray(result.attempts) &&
        Array.isArray(result.titlePath) &&
        result.titlePath.length > 0 &&
        result.titlePath.every((part: unknown) => typeof part === "string" && part.trim()) &&
        typeof result.id === "string" &&
        result.id &&
        !ids.has(result.id) &&
        result.targetId === run.targets[0].id &&
        typeof result.selected === "boolean",
    );
    ids.add(result.id);
    if (result.selected) {
      const test = trace(result, interrupted);
      // A map cell is a single journey in one execution. The static timing
      // report can still aggregate repeated samples in the same file.
      requireEvidence(!forMap || !selectedTitles.has(test.label));
      selectedTitles.add(test.label);
      tests.push(test);
    } else {
      // Discovery also lists siblings that were never run. Their names can
      // change independently of the selected journey validated by trace().
      requireEvidence(result.status === "skipped" && !result.attempts.length);
    }
  }
  const passed = tests.filter((t) => t.passed).length;
  const skipped = tests.filter((t) => t.skipped).length;
  const cancelled = tests.filter((t) => t.cancelled).length;
  const summary = run.summary;
  requireEvidence(
    tests.length &&
      summary.discovered === run.results.length &&
      summary.selected === tests.length &&
      summary.executed === tests.length - skipped &&
      summary.passed === passed &&
      summary.failed === tests.length - passed - skipped - cancelled &&
      summary.skipped === skipped &&
      !summary.flaky &&
      summary.interrupted === cancelled &&
      (run.status === "passed"
        ? run.exitCode === 0 && !run.errors.length && passed === tests.length
        : interrupted
          ? run.exitCode === 130
          : (run.status === "failed" || run.status === "error") && run.exitCode !== 0),
  );
  const digest = sha(bytes);
  return {
    digest,
    startedAt: timestamp(run.startedAt),
    status: run.status,
    date: run.finishedAt,
    ms: duration(run.durationMs),
    passed: run.status === "passed",
    tests,
    captures: forMap ? collectFrames(report, digest) : [],
  };
}

function escape(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function elapsed(ms: number) {
  if (ms < 1000) return `${Number(ms.toFixed(2))} ms`;
  return `${(ms / 1000).toFixed(3)} s`;
}

function median(values: number[]) {
  values.sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2);
  return (values[middle] + values[Math.floor((values.length - 1) / 2)]) / 2;
}

function measure(series: Pick<Timing, "ms">[]) {
  const values = series.map((t) => t.ms);
  const mid = median(values);
  const range =
    values.length > 1
      ? `<small>${values.length}× · ${elapsed(values[0])} – ${elapsed(values[values.length - 1])}</small>`
      : "";
  return `<span class="time">${elapsed(mid)}${range}</span>`;
}

function status(passed: boolean) {
  const path = passed ? "M5 10l3 3 7-7" : "M7 7l6 6M13 7l-6 6";
  return `<span class="status ${passed ? "success" : "failure"}"><svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20"><circle cx="10" cy="10" r="9" fill="currentColor" fill-opacity=".12"/><path d="${path}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg><span class="sr">${passed ? "Passed" : "Failed"}</span></span>`;
}

// Align by position and reviewed label, so a different action at the same
// position is never silently included in the original action’s distribution.
function rows(parent: Trace[]): string {
  const groups = new Map<string, Trace[]>();
  for (const test of parent) {
    for (const [index, child] of test.children.entries()) {
      const key = index + "/" + child.label;
      const group = groups.get(key) ?? [];
      group.push(child);
      groups.set(key, group);
    }
  }
  const scale = median(parent.map((t) => t.ms));
  return Array.from(groups.values(), (series) => {
    const { label, route } = series[0];
    const passed = series.every((t) => t.passed);
    const title = `<span class="caption">${escape(label)}${route ? `<small class="path">${escape(route.from)} <span aria-hidden="true">→</span> ${escape(route.to)}</small>` : ""}</span>`;
    const row = `${status(passed)}${title}${bar(series, scale)}${measure(series)}`;
    if (!route) return `<div class="row action">${row}</div>`;
    return `<details class="step"${route === routes.result || !passed ? " open" : ""}>
      <summary class="row">${row}<span class="chevron" aria-hidden="true"></span></summary>
      <div class="inside"><p><b>Expected</b> ${escape(route.check)}</p>
      ${rows(series)}</div>
    </details>`;
  }).join("");
}

function bar(series: Trace[], scale: number) {
  const ratio = (ms: number) => (scale > 0 ? Math.min(100, (ms * 100) / scale) : 0);
  const left = ratio(median(series.map((t) => t.offset)));
  const width = Math.min(100 - left, ratio(median(series.map((t) => t.ms))));
  return `<span class="track" aria-hidden="true"><span style="left:${left.toFixed(3)}%;width:${width.toFixed(3)}%"></span></span>`;
}

function date(iso: string) {
  const day = new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(iso));
  return `<time datetime="${iso}">${day} · ${iso.slice(11, 19)} UTC</time>`;
}

function render(runs: RecordSummary[], icon: string) {
  runs.sort((a, b) => a.date.localeCompare(b.date));
  const tests = runs.flatMap((r) => r.tests);
  const observed = new Set(tests.flatMap((test) => test.children.map((child) => child.route)));
  const keys = (Object.keys(routes) as (keyof typeof routes)[]).filter((key) =>
    observed.has(routes[key]),
  );
  const cases = catalog
    .map((j) => tests.filter((t) => t.label === j.title))
    .filter((t) => t.length);
  const allPassed = runs.every((r) => r.passed);
  const passed = tests.filter((t) => t.passed).length;
  const wall = runs.reduce((sum, r) => sum + r.ms, 0);
  const actions = tests
    .flatMap((t) => t.children)
    .reduce((n, child) => n + (child.route ? child.children.length : 1), 0);
  const live = cases.find((group) => group[0].label === journeys.send.title) ?? [];
  const answer = live.length === 1 ? live[0].answer : undefined;
  const persisted =
    answer && tests.some((t) => t.label === journeys.reopen.title && t.answer === answer);
  const responses = live
    .filter((t) => t.passed)
    .map((t) => {
      const send = t.children.find((s) => s.route === routes.send);
      const result = t.children.find((s) => s.route === routes.result);
      requireEvidence(send && result && send.offset <= result.offset);
      return { ms: result.offset + result.ms - send.offset };
    });
  const spotlight =
    cases.find((group) => group.some((t) => !t.passed)) ?? (live.length ? live : cases[0]);
  const longest = cases.reduce((ms, group) => Math.max(ms, median(group.map((t) => t.ms))), 0);
  const repeated = cases.some((group) => group.length > 1);
  const cards = cases
    .map((group) => {
      const [feature, name] = group[0].label.split(" · ");
      const passed = group.filter((t) => t.passed).length;
      return `<details class="case"${group === spotlight ? " open" : ""}>
      <summary class="row">${status(passed === group.length)}
      <span class="caption"><small>${escape(feature)}${group.length > 1 ? ` · ${passed}/${group.length} passed` : ""}</small>${escape(name)}</span>
      ${bar(group, longest)}${measure(group)}<span class="chevron" aria-hidden="true"></span></summary>
      <div class="steps">${rows(group) || "<p>No actions recorded.</p>"}</div>
    </details>`;
    })
    .join("");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Cursor IDE · Relay desktop tests</title><style>${styles}${mapStyles}</style></head>
<body><main>
<header><div class="brand"><img width="30" height="30" alt="" src="data:image/png;base64,${icon}">Relay <span>Desktop tests</span></div>${date(runs[runs.length - 1].date)}</header>
<section aria-labelledby="title">
<div class="hero"><div><h1 id="title">Cursor IDE</h1><p>Projects and Cloud Agents on macOS</p></div>
<strong class="verdict ${allPassed ? "success" : "failure"}">${status(allPassed)} ${allPassed ? "All tests passed" : "Review needed"}</strong></div>
<dl>
<div><dt>Test executions passed</dt><dd>${passed}<span> / ${tests.length}</span></dd></div>
<div><dt>UI actions &amp; checks</dt><dd>${actions}</dd></div>
<div><dt>Runner wall time</dt><dd>${elapsed(wall)}</dd></div>
<div><dt>Cloud round trip</dt><dd>${responses.length ? measure(responses) : live.length ? "Unverified" : "Not covered"}</dd></div>
</dl>
<p class="scope">${
    responses.length
      ? `<b>${live.length === 1 ? "The live reply" : responses.length + " of " + live.length + " live replies"} matched the expected response.</b> The round trip includes the desktop actions from Send through verification. Cloud worker execution was not inspected.`
      : live.length
        ? "The live response check did not establish a match."
        : "These tests did not check a live Cloud Agent response."
  }</p>
${
  answer
    ? `<div class="proof"><b>Synthetic telemetry</b>
<p>Relay independently filtered the invalid and duplicate packets, found the gaps and checked the agent’s reply.${persisted ? " The same answer was verified after reopening the project." : ""}</p>
<code>${escape(answer)}</code></div>`
    : ""
}
${navigationPanel(new Set(keys))}
</section>
<section aria-labelledby="timings">
<h2 id="timings">Action timings</h2>
<p>Expand a test to see its route, then a step to inspect each action. Bars show elapsed time within the parent step or test. Test bars compare durations.</p>
${repeated ? "<p>Repeated measurements show the median, sample count and range. Bars use median start times and durations.</p>" : ""}
<div class="cases">${cards}</div>
</section>
<footer><details><summary>Source reports <span>${runs.length}</span><span class="chevron" aria-hidden="true"></span></summary>
<p>Runner wall time adds up the full E2E runs, including setup and cleanup. Steps include their nested actions. Each SHA-256 digest identifies the original report file.</p>
<ol>${runs.map((r) => `<li>${status(r.passed)} ${date(r.date)} · ${elapsed(r.ms)}<code>${r.digest}</code></li>`).join("")}</ol></details>
<p>Relay &nbsp; / &nbsp; E2E ${escape(runnerVersion)} &nbsp; / &nbsp; macOS</p></footer>
</main></body></html>`;
}

const styles = `
:root{color-scheme:light;--ink:#182333;--sub:#536274;--rule:#dde3ea;--paper:#fff;--blue:#34689c;--muted:#f5f8fb}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased;font-variant-numeric:tabular-nums}
::selection{background:#dfedfc}
main{width:min(1040px,90%);margin:auto;padding-bottom:48px}
header,.brand,.hero,.verdict,footer summary{display:flex;align-items:center}
header,.hero{justify-content:space-between;gap:18px;flex-wrap:wrap}
header{border-bottom:1px solid var(--rule);padding:24px 0}
.brand{font-size:19px;font-weight:670;letter-spacing:-.04em;gap:10px}
.brand span,time,footer p{font-size:13px;font-weight:450;letter-spacing:0;color:var(--sub)}
.brand span{border-left:1px solid var(--rule);padding-left:16px;margin-left:6px}
.hero{margin:clamp(32px,5vw,62px) 0 32px}
h1,h2,p,dd,dl{margin:0}
h1,h2{font-weight:620;letter-spacing:-.045em;text-wrap:balance;line-height:1.1}
h1{font-size:clamp(42px,6vw,66px)}
h2{font-size:27px;margin:46px 0 10px}
p{color:var(--sub);text-wrap:pretty;font-size:14px}
.hero p{font-size:18px;margin-top:9px;letter-spacing:-.01em}
.verdict{gap:8px;font-weight:570;font-size:16px}
.success{color:#167050}
.failure{color:#ae3a27}
.status{display:inline-flex;vertical-align:middle}
.sr{clip-path:inset(50%);position:absolute;width:1px;height:1px;overflow:hidden}
dl{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:24px 12px;border-block:1px solid var(--rule);padding:22px 0}
dt{font-size:13px;color:var(--sub);font-weight:500}
dd{font-size:clamp(20px,2.6vw,30px);font-weight:560;letter-spacing:-.035em;line-height:1.25;margin-top:4px}
dd>span:not(.time){color:var(--sub)}
dd small{letter-spacing:0}
.scope{margin-top:17px}
.proof{margin-top:18px;background:var(--muted);border-radius:12px;padding:16px 22px}
.proof p{margin-top:4px}
.proof code{margin:10px 0 0;color:var(--blue);font-size:14px;line-height:1.65}
b{font-weight:600;color:var(--ink)}
.cases{margin-top:20px;border:1px solid var(--rule);border-radius:15px;overflow:hidden;box-shadow:0 2px 6px #19294406}
summary{list-style:none;cursor:pointer;transition:background-color .15s ease-out}
summary:focus-visible{outline:2px solid var(--ink);outline-offset:-3px}
summary::-webkit-details-marker{display:none}
.chevron{width:8px;height:8px;display:inline-block;border:solid var(--sub);border-width:0 1.5px 1.5px 0;transform:rotate(-45deg)}
details[open]>summary .chevron{transform:rotate(45deg) translate(-2px,-2px)}
.row{display:grid;grid-template-columns:20px minmax(0,1.55fr) minmax(100px,1fr) minmax(182px,.65fr) 10px;gap:14px;align-items:center;padding:18px 24px}
.case+.case,.steps,.steps>*+*,.action+.action{border-top:1px solid var(--rule)}
.case>summary{font-size:17px;letter-spacing:-.018em;font-weight:580}
small{display:block;font-size:12px;font-weight:460;letter-spacing:0;line-height:1.5;color:var(--sub)}
.caption small:not(.path){margin-bottom:2px;font-size:13px}
.time{white-space:nowrap}
.row .time{text-align:right;font-weight:530}
.track{position:relative;border-radius:3px;height:6px;background:#e6edf3;overflow:hidden}
.track span{position:absolute;height:100%;border-radius:3px;background:var(--blue)}
.failure~.track span{background:#be583f}
.steps{background:var(--muted);padding-inline:26px}
.steps .row{padding-block:13px;font-size:15px;font-weight:520}
.path{margin-top:3px}
.inside{margin:0 24px 18px 57px;background:var(--paper);border:1px solid var(--rule);border-radius:10px;padding:0 16px}
.inside p{padding:12px 0;border-bottom:1px solid var(--rule);font-size:13px}
.inside b{margin-right:.45em}
.steps .action{padding:11px 0;font-size:14px;font-weight:440;grid-template-columns:20px minmax(0,1.55fr) minmax(78px,1fr) minmax(182px,.65fr)}
.action .track{height:4px}
footer{margin-top:28px}
footer summary{gap:8px;min-height:44px;font-weight:540}
footer summary span{color:var(--sub)}
footer summary .chevron{margin-left:auto;margin-right:6px}
footer>p{margin-top:26px;border-top:1px solid var(--rule);padding-top:20px}
ol{padding:0;list-style:none}
li{margin-top:14px;font-size:13px}
code{display:block;font:12px/1.5 ui-monospace,monospace;color:var(--sub);overflow-wrap:anywhere;margin:4px 0 0 24px}
@media(hover:hover){summary:hover{background:#edf4fb}}
@media(max-width:800px){
 dl{grid-template-columns:repeat(2,minmax(0,1fr))}
 .steps{padding-inline:8px}
 .inside{margin:0 8px 12px}
 .row,.steps .action{grid-template-columns:20px 1fr auto 10px;gap:8px 10px;padding:14px 12px}
 .steps .action{grid-template-columns:20px 1fr auto}
 .track{grid-column:2/4;grid-row:2;height:4px}
 .row .time{font-size:14px}
 .case>summary{font-size:16px}
}
@media(max-width:540px){
 header{gap:10px;padding-block:16px}
 .hero{margin-bottom:20px;gap:10px}
 .hero p{font-size:16px}
 .steps,.inside{padding-inline:6px}
 .row,.steps .action{grid-template-columns:20px 1fr auto;gap:5px 9px;padding:12px 10px}
 .steps .action{padding:10px 4px}
 .row .time{grid-row:2;grid-column:2/-1;text-align:left}
 .row .time small{display:inline;margin-left:6px}
 .track{grid-row:3;grid-column:2/-1}
 .inside{margin-inline:0}
 .inside p{padding:12px 6px}
 .case>summary,.steps .row{font-size:14px}
 .steps .action .time{font-size:13px}
}
@media print{
 main{width:100%}
 .chevron{display:none}
 details::details-content{content-visibility:visible}
 .row,li{break-inside:avoid}
 .track{-webkit-print-color-adjust:exact;print-color-adjust:exact}
}`;

// Keep every declared branch, including steps a failed run never reached.
// A later failure supersedes earlier passes. No step is borrowed across runs.
export function mapCases(runs: RecordSummary[]) {
  const tests = [...runs]
    .sort((a, b) => a.date.localeCompare(b.date))
    .flatMap((run) =>
      run.tests.map((test) => ({
        ...test,
        benchmark: run.benchmark,
        finishedAt: timestamp(run.date),
      })),
    );
  function observation(trace?: Trace) {
    if (!trace) return { status: "planned" as const };
    if (trace.skipped) return { status: "skipped" as const };
    return {
      status: trace.cancelled
        ? ("cancelled" as const)
        : trace.passed
          ? ("passed" as const)
          : ("failed" as const),
      durationMs: trace.ms,
    };
  }
  return Object.entries(journeys).map(([id, journey]) => {
    const series = tests.filter((test) => test.label === journey.title);
    const latest = series.at(-1);
    const observed = latest?.children.filter((step) => step.route);
    const [group, title] = journey.title.split(" · ", 2);
    return {
      id,
      group,
      title,
      target: "macOS",
      executions: series.length,
      finishedAt: latest?.finishedAt,
      ...observation(latest),
      ...latest?.benchmark?.environment,
      ...(latest?.benchmark?.blocked && { status: "blocked" as const }),
      steps: journey.steps.map((key, i) => {
        const { action, from, to, check } = routes[key];
        const step = observed?.[i];
        return {
          key,
          label: action,
          from,
          to,
          check,
          ...observation(step),
          ...(step?.frame ? { frame: step.frame } : {}),
          actions: step?.children.map((child) => ({
            label: child.label,
            offsetMs: child.offset,
            ...observation(child),
          })),
        };
      }),
    };
  });
}

const options =
  "--report /absolute/report.json [--report /absolute/another.json] --out /absolute/new.html";
const usage = "Usage: tsx scripts/ide-showcase.ts " + options;
export const mapUsage =
  "Usage: tsx scripts/export-ide-map.mts " + options + " [--approved-frames /absolute/review.json]";

async function writeReport(
  args: string[],
  kind: "report" | "map",
  renderHTML: (runs: RecordSummary[]) => Promise<string>,
) {
  const helpText = kind === "map" ? mapUsage : usage;
  const {
    values: { report, out, help, "approved-frames": approvals },
  } = parseArgs({
    args,
    options: {
      report: { type: "string", multiple: true },
      out: { type: "string" },
      help: { type: "boolean" },
      "approved-frames": { type: "string" },
    },
  });
  if (help) {
    console.log(helpText);
    return;
  }
  if (
    !report?.length ||
    (approvals !== undefined && (kind !== "map" || !isAbsolute(approvals))) ||
    !report.every(isAbsolute) ||
    !out ||
    !isAbsolute(out) ||
    extname(out) !== ".html"
  )
    throw Error(helpText);
  const seen = new Set<string>();
  const runs: RecordSummary[] = [];
  for (const path of report)
    runs.push(parseIDEReport(await readEvidence(path, 32 * 1024 * 1024), seen, kind === "map"));
  if (approvals) {
    const images = await approveFrames(
      approvals,
      runs.flatMap((run) => run.captures),
    );
    for (const run of runs) {
      for (const frame of run.captures) {
        const image = images.get(frame);
        if (!image) continue;
        const parent = run.tests.find((test) => test.label === frame.title);
        const step = parent?.children.filter((child) => child.route)[frame.stepIndex];
        requireEvidence(step?.route === routes[frame.route]);
        step.frame = image;
      }
    }
  }
  await writeFile(out, await renderHTML(runs), { flag: "wx", mode: 0o600 });
}

export function writeShowcase(args: string[]) {
  return writeReport(args, "report", async (runs) => {
    const icon = await readFile(new URL("../../app/public/relay-icon.png", import.meta.url));
    return render(runs, icon.toString("base64"));
  });
}

export function mapHistory(runs: RecordSummary[]) {
  return runs
    .map((run) => ({
      id: run.digest,
      ...(run.benchmark && { launchMode: run.benchmark.launchMode }),
      startedAt: run.startedAt,
      finishedAt: timestamp(run.date),
      durationMs: run.ms,
      status: run.status,
      cases: mapCases([run]).filter((c) => c.executions > 0),
    }))
    .sort(
      (a, b) =>
        b.startedAt - a.startedAt || b.finishedAt - a.finishedAt || a.id.localeCompare(b.id),
    );
}

export type IDEHistory = ReturnType<typeof mapHistory>;

export function writeIDEMap(
  args: string[],
  renderMap: (cases: ReturnType<typeof mapCases>, history: IDEHistory) => Promise<string>,
) {
  return writeReport(args, "map", (runs) => renderMap(mapCases(runs), mapHistory(runs)));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await writeShowcase(process.argv.slice(2));
  } catch (error) {
    console.error(
      error instanceof Error && error.message === usage
        ? usage
        : "Could not export the IDE report. Check the macOS report inputs and choose a new HTML file.",
    );
    process.exitCode = 1;
  }
}
