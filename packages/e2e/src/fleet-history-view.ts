import { createHash } from "node:crypto";
import { css } from "./fleet-html-view.js";
import type { FleetHistory } from "./fleet-history.js";

const style =
  css +
  `
h1{margin-bottom:12px}h2+p{margin:4px 0 10px}
.numbers{gap:16px;justify-content:space-between;margin:18px 0;flex-wrap:wrap}.numbers small{font-size:12px}
.numbers b{font-size:25px}.table{overflow:auto;margin:10px 0 24px}
table{width:100%;border-collapse:collapse;text-align:right;font-size:13px;white-space:nowrap}
td,th{padding:12px 15px;border-top:1px solid var(--line)}
th{background:var(--bg);font-weight:550;border-top:none;color:var(--muted)}
td:first-child,th:first-child,td:nth-child(2),th:nth-child(2){text-align:left}
#issues td{white-space:normal}#issues td:nth-child(2){min-width:120px}
tbody tr:hover{background:var(--bg)}
td span{display:inline-block;font-size:12px;font-weight:550;margin-right:8px}
.bar{display:flex;align-items:center;gap:3px;justify-content:flex-end}
.bar b{display:block;height:16px;min-width:5px;width:10px;border-radius:3px;background:currentColor}
.bar .unplanned{background:transparent;border:1px dashed var(--muted)}
.muted{color:var(--muted)}.id{display:block;max-width:14ch;overflow:hidden;text-overflow:ellipsis;user-select:all;white-space:nowrap}
.id:hover,.id:focus{overflow:auto;text-overflow:clip}
#issues{max-height:520px}#issues th{position:sticky;top:0;z-index:1}#issues td:first-child{min-width:125px}
#runs{max-height:345px}#runs th{position:sticky;top:0}
#key{display:flex;gap:14px;flex-wrap:wrap;align-items:center;font-size:12px;margin-top:12px}
#key b{font-weight:550}.notice{margin-top:16px}
.toolbar h2{font-size:19px}
@media(max-width:650px){.numbers{gap:12px;display:grid;grid-template-columns:1fr 1fr}.numbers b{font-size:22px}td,th{padding:10px 12px}.toolbar{margin-top:20px}#key{gap:7px}.toolbar input{min-width:110px}}
`;
const script = `
const tag=document.querySelector('select'), search=document.querySelector('input');
const rows=Array.from(document.querySelectorAll('#issues tbody tr'));
function filter(){
  let n=0;
  for(const r of rows){
    r.hidden=!r.dataset.flags.split(' ').includes(tag.value)&&!!tag.value || !r.querySelector('code').textContent.includes(search.value.toLowerCase().trim());
    if(!r.hidden)n++;
  }
  document.getElementById('count').textContent=String(n);
  document.getElementById('empty').hidden=n!==0;
}
tag.onchange=search.oninput=filter;
`;
const colors: Record<string, string> = {
  passed: "good",
  failed: "bad",
  incomplete: "warn",
  missing: "muted",
  inconclusive: "warn",
  unplanned: "muted",
  regression: "bad",
  recurring: "bad",
  mixed: "warn",
  slower: "warn",
  dropped: "muted",
};
const labels: Record<string, string> = {
  passed: "Passed",
  failed: "Failed",
  incomplete: "Incomplete",
  missing: "Missing",
  inconclusive: "Inconclusive",
  unplanned: "Unplanned",
  regression: "New failure",
  recurring: "Recurring",
  mixed: "Mixed",
  slower: "Slower",
  dropped: "Dropped",
};
const hash = (s: string) => createHash("sha256").update(s).digest("base64");
const time = (n: number) => new Date(n).toISOString().slice(5, 16).replace("T", " ");
function duration(ms: number | null) {
  if (ms === null) return "—";
  if (ms < 1000) return Math.round(ms) + " ms";
  if (ms < 60000) return (ms / 1000).toFixed(1) + " s";
  return Math.floor(ms / 60000) + "m " + Math.floor((ms % 60000) / 1000) + "s";
}

// All values come from emitted counters, fixed enums, dates and verified hashes.
// No test titles, context, raw errors, selectors or project paths are interpolated.
export function historyPage(h: FleetHistory) {
  const latest = h.runs.at(-1)!;
  const change = h.changes
    ? Object.entries(h.changes)
        .filter(([, v]) => v)
        .map(([k]) => k)
        .join(", ")
    : "";
  const summary = !h.changes
    ? "One run recorded. Add more runs to compare outcomes."
    : change
      ? "Changed since the prior run · " +
        change +
        ". " +
        (h.changes.project
          ? "Project inputs changed. Direct regression comparison is unavailable."
          : "")
      : "Same build, project and case selection as the previous run.";
  const metric = (label: string, n: string | number, color = "") =>
    `<b class="${color}">${n}<small>${label}</small></b>`;
  const row = (
    r: FleetHistory["rows"][number],
  ) => `<tr data-flags="${r.flags.join(" ")}"><td><code class="id" tabindex="0" title="${r.id}">${r.id}</code><small>${r.shard ? "Shard " + r.shard : "Outside plan"}</small></td>
    <td>${r.flags.map((k) => `<span class="${colors[k]}">${labels[k]}</span>`).join("")}</td>
    <td><div class="bar" role="img" aria-label="${r.timeline.map((v) => labels[v]).join(", ")}">${r.timeline.map((v, i) => `<b class="${colors[v]} ${v}" title="${time(h.runs[i].createdAt)} UTC · ${labels[v]}"></b>`).join("")}</div></td>
    <td>${duration(r.medianMs)}</td><td>${duration(r.durationMs)}</td></tr>`;
  const runs = h.runs
    .slice()
    .reverse()
    .map(
      (r) =>
        `<tr><td>${time(r.createdAt)}</td><td class="${colors[r.status]}">${labels[r.status]}</td><td><code>${r.build.slice(0, 10)}</code></td><td><code>${r.project.slice(0, 10)}</code></td><td>${r.passed} / ${r.planned}</td><td>${r.failed}</td><td>${r.missing + r.inconclusive}</td><td>${duration(r.p95Ms)}</td><td>${duration(r.elapsedMs)}</td></tr>`,
    )
    .join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'sha256-${hash(style)}'; script-src 'sha256-${hash(script)}'; base-uri 'none'; form-action 'none'">
  <title>Relay · Run history</title><style>${style}</style></head><body>
  <header><div class="wrap"><b><i></i>Relay</b><span>Desktop fleet</span><time>${h.runs.length} ${h.runs.length === 1 ? "run" : "runs"} · ${new Date(latest.createdAt).toISOString().slice(0, 10)} UTC</time></div></header>
  <main class="wrap"><h1>Run history</h1><div class="overview"><section><h2>Latest run <small>${latest.passed} of ${latest.planned} passed</small></h2>
  <div class="numbers">${metric("New failures", h.changes && !h.changes.project ? h.latest.regressions : "—", h.latest.regressions ? "bad" : "")}${metric("Recurring", h.latest.recurring, h.latest.recurring ? "bad" : "")}${metric("Mixed", h.latest.mixed, h.latest.mixed ? "warn" : "")}${metric("Slower", h.latest.slowdowns, h.latest.slowdowns ? "warn" : "")}</div>
  <p>${summary}</p><p>${h.latest.added} added · ${h.latest.dropped} dropped · ${h.latest.missing} missing · ${h.latest.inconclusive} inconclusive</p></section>
  <section><h2>Pilot timings <small>${h.pilot.runs} clean · ${h.pilot.cases} samples</small></h2>
  <div class="numbers">${metric("Median test", duration(h.pilot.p50Ms))}${metric("Test p95", duration(h.pilot.p95Ms))}${metric("Shard overhead p95", duration(h.pilot.p95OverheadMs))}</div>
  <p>Complete passing runs with the latest build, project and selection. Overhead includes setup and teardown.</p></section></div>
  <div class="toolbar"><h2>Cases to inspect <small id="count" aria-live="polite">${h.rows.length}</small></h2><select aria-label="Filter by finding"><option value="">All findings</option>${["regression", "recurring", "mixed", "slower", "failed", "missing", "inconclusive", "dropped"].map((k) => `<option value="${k}">${labels[k]}</option>`).join("")}</select><input aria-label="Search case ID" type="search" placeholder="Find case ID"></div>
  <p>Latest result at right. A mixed case both passed and failed on the same build and project. Check its evidence before calling it flaky.</p>
  <div id="key">${["passed", "failed", "missing", "inconclusive", "unplanned"].map((k) => `<b class="${colors[k]}">${labels[k]}</b>`).join("")}</div>
  <div class="table" id="issues"><table aria-label="Case findings"><thead><tr><th>Case ID</th><th>Finding</th><th>Oldest to newest</th><th>Prior median</th><th>Latest</th></tr></thead><tbody>${h.rows.map(row).join("")}</tbody></table><p id="empty" ${h.rows.length ? "hidden" : ""}>No matching findings.</p></div>
  <h2>All runs</h2><p>Newest first. Unverified totals include missing results and inconclusive attempts.</p>
  <div class="table" id="runs"><table aria-label="Run totals"><thead><tr><th>Time (UTC)</th><th>Run</th><th>Build</th><th>Project</th><th>Passed</th><th>Failed</th><th>Unverified</th><th>Test p95</th><th>Elapsed</th></tr></thead><tbody>${runs}</tbody></table></div>
  <p>A recurring case failed at least twice on this project. A slower case took at least 50% and 1 second longer than the median of three or more earlier passes. Use the full case ID in the private shard report to investigate.</p>
  </main><script>${script}</script></body></html>`;
}
