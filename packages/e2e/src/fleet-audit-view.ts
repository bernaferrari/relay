import { createHash } from "node:crypto";
import { css } from "./fleet-html-view.js";
import { auditIssues, type FleetAudit } from "./fleet-audit.js";

const style =
  css +
  `
main{display:grid;gap:20px}
section{min-width:0}
.head{display:flex;justify-content:space-between;gap:12px;align-items:baseline;flex-wrap:wrap}
.head p{font-weight:500}h1{margin-bottom:4px}
.numbers{display:grid;grid-template-columns:repeat(4,1fr);gap:16px;margin:20px 0 0}
.numbers b{font-size:26px}
ol{list-style:none;margin:12px 0 0;padding:0}
li{display:grid;align-items:baseline;grid-template-columns:140px 100px 104px minmax(0,1fr);gap:8px 18px;padding:14px 0;border-top:1px solid var(--line)}
li:last-child{padding-bottom:0}
li small{display:block;margin-top:3px;font-size:12px}
li p+p{margin-top:6px}
li p{overflow-wrap:anywhere}li b{font-weight:550}
@media(max-width:820px){li{grid-template-columns:1fr 1fr 1fr}li div{grid-column:1/-1}li b:last-of-type{text-align:right}}
@media(max-width:540px){.numbers{grid-template-columns:repeat(2,1fr)}li{grid-template-columns:1fr auto;gap:8px}li b:last-of-type{text-align:left;grid-column:1/-1;font-size:13px}li b:last-of-type small{display:inline;margin-left:5px}}
`;

const title = {
  healthy: "All windows passed",
  failed: "Failed checks",
  incomplete: "Incomplete evidence",
};
const status = {
  passed: ["Passed", "good"],
  failed: ["Failed", "bad"],
  incomplete: ["Incomplete", "warn"],
  missing: ["Missing", "warn"],
};
const stamp = (iso: string) => iso.slice(0, 16).replace("T", " ") + " UTC";

// The export is a static view of fixed categories, generated dates and counts.
// Never interpolate project names, test details, paths or runner messages.
export function auditPage(report: FleetAudit) {
  const { counts } = report;
  const rows = report.windows
    .map((row) => {
      const [label, color] = status[row.state];
      return `<li>
      <time datetime="${row.start}">${row.start.slice(0, 10)}<small>${row.start.slice(11, 16)} – ${row.deadline.slice(11, 16)} UTC</small></time>
      <span class="status ${color}">${label}</span>
      <b>${row.planned === null ? "—" : row.clean + " / " + row.planned}<small>Clean checks</small></b>
      <div>${row.issues.length ? row.issues.map((issue) => `<p>${auditIssues[issue]}</p>`).join("") : "<p>All checks passed on time.</p>"}</div>
    </li>`;
    })
    .join("");
  const hash = createHash("sha256").update(style).digest("base64");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'sha256-${hash}'; base-uri 'none'; form-action 'none'">
  <title>Relay · Schedule audit</title><style>${style}</style></head>
  <body><header><div class="wrap"><b><i></i>Relay</b><span>Schedule audit</span><time datetime="${report.asOf}">${stamp(report.asOf)}</time></div></header>
  <main class="wrap">
    <section><h1>${title[report.status]}</h1>
      <p>${report.expected} closed ${report.expected === 1 ? "window" : "windows"} through ${stamp(report.closedThrough)} · Minimum ${report.minimumTests} ${report.minimumTests === 1 ? "test" : "tests"} per window · ${report.selectionLocked ? "Reviewed test list required" : "Test count only"}</p>
      <div class="numbers">
        <b class="good">${counts.passed}<small>Passed</small></b>
        <b class="${counts.failed ? "bad" : ""}">${counts.failed}<small>Failed</small></b>
        <b class="${counts.incomplete ? "warn" : ""}">${counts.incomplete}<small>Incomplete</small></b>
        <b class="${counts.missing ? "warn" : ""}">${counts.missing}<small>Missing</small></b>
      </div>
    </section>
    <section><div class="head"><h2>Scheduled windows</h2><p>Newest first · UTC</p></div><ol>${rows}</ol></section>
    <p>The active window is excluded. Counts use verified reports. Review the original run before repeating actions on a worker.</p>
  </main></body></html>`;
}
